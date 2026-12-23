import { spawn, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { createUpdateFixture } from './native-update-fixture.mjs';

const flags = process.argv.slice(2);
assert.ok(
	flags.every((arg) => ['--release', '--bulk'].includes(arg)),
	'Only --release and --bulk are supported.',
);
const release = flags.includes('--release');
const bulk = flags.includes('--bulk');
const output = resolve(bulk ? 'work/native-bulk' : 'work/native');
await mkdir(output, { recursive: true });
await rm(join(output, 'report.json'), { force: true });
const root = await mkdtemp(join(tmpdir(), 'svnbox-tauri-native-'));
let updater;

function run(command, args, options = {}) {
	return new Promise((done, reject) => {
		const child = spawn(command, args, { stdio: 'inherit', ...options });
		child.once('error', reject);
		child.once('exit', (code) => (code === 0 ? done() : reject(new Error(`${command} exited ${code}`))));
	});
}

function svn(...args) {
	return execFileSync('/opt/homebrew/bin/svn', args, { encoding: 'utf8' });
}

async function seedWorkingCopy(wc) {
	await writeFile(join(wc, 'README.md'), 'initial\n');
	await writeFile(join(wc, 'other.txt'), 'other\n');
	await writeFile(join(wc, 'absent.txt'), 'missing file\n');
	await writeFile(join(wc, 'already.txt'), 'scheduled deletion\n');
	await mkdir(join(wc, 'gone'));
	await Promise.all(Array.from({ length: 125 }, (_, index) => writeFile(join(wc, 'gone', `item-${index}.txt`), 'missing child\n')));
	svn('add', '--force', wc);
	svn('commit', wc, '-m', 'Initial files');
	svn('delete', join(wc, 'already.txt'));
	await rm(join(wc, 'absent.txt'));
	await rm(join(wc, 'gone'), { recursive: true });
	await writeFile(join(wc, 'README.md'), 'native edit\n');
	await writeFile(join(wc, 'other.txt'), 'other native edit\n');
	await Promise.all(Array.from({ length: 80 }, (_, index) => writeFile(join(wc, `batch-${index}.txt`), 'unversioned\n')));
	await mkdir(join(wc, 'folder'));
	await writeFile(join(wc, 'folder', 'child.txt'), 'nested\n');
}

try {
	updater = await createUpdateFixture(root);
	const buildEnv = { ...process.env, TAURI_CONFIG: JSON.stringify({ identifier: 'app.svnbox.desktop.smoke', plugins: { updater: updater.config } }) };
	const repository = join(root, 'repository');
	const wc = join(root, 'working-copy');
	execFileSync('/opt/homebrew/bin/svnadmin', ['create', repository]);
	const url = pathToFileURL(repository).href;
	svn('mkdir', `${url}/trunk`, '-m', 'Create trunk');
	svn('checkout', `${url}/trunk`, wc);
	if (bulk) {
		// Combined absolute paths exceed macOS ARG_MAX.
		for (let offset = 0; offset < 4240; offset += 80) {
			await Promise.all(Array.from({ length: 80 }, (_, index) => writeFile(join(wc, `资源 @ ${'x'.repeat(175)}-${offset + index}.txt`), 'bulk\n')));
		}
	} else {
		await seedWorkingCopy(wc);
	}
	await run('cargo', ['build', '--manifest-path', 'src-tauri/Cargo.toml', '--locked', '--features', 'native-smoke,tauri/custom-protocol', ...(release ? ['--release'] : [])], {
		env: buildEnv,
	});
	await run(resolve(`src-tauri/target/${release ? 'release' : 'debug'}/svnbox-app`), [], {
		env: {
			...buildEnv,
			SVNBOX_DATA_DIR: join(root, 'data'),
			SVNBOX_SMOKE_OUTPUT: output,
			SVNBOX_SMOKE_WC: wc,
			SVNBOX_SMOKE_SVN: resolve('resources/svn/darwin-arm64/bin/svn'),
			SVNBOX_SMOKE_UPDATER: '1',
			SVNBOX_SMOKE_BULK: bulk ? '1' : '0',
		},
		timeout: bulk ? 240000 : 90000,
	}).catch(async (error) => {
		const report = await readFile(join(output, 'report.json'), 'utf8')
			.then(JSON.parse)
			.catch(() => null);
		throw new Error(report?.error || 'Native application exited without a report', { cause: error });
	});
	const report = JSON.parse(await readFile(join(output, 'report.json'), 'utf8'));
	assert.equal(report.success, true, report.error);
	if (bulk) {
		assert.equal(svn('info', '--show-item', 'revision', url).trim(), '2');
		assert.equal(svn('list', `${url}/trunk`).trim().split('\n').length, 4240);
		assert.equal(svn('status', wc).trim(), '');
	} else {
		updater.verify();
	}
	console.log(`PASS: ${report.checks.length} native WebKit / Rust checks. Screenshots: ${output}`);
} finally {
	await updater?.close();
	await rm(root, { recursive: true, force: true });
}
