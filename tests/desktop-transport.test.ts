import { describe, expect, it } from 'vitest';
import { nativeInput } from '../src/renderer/src/desktop/transport';
import { schemas } from '../src/shared/validation';

describe('Tauri JSON transport', () => {
	it('keeps large working copy selections intact while validating every path', () => {
		const paths = Array.from({ length: 10_001 }, (_, index) => `assets/${index}.js`);
		const session = { wcId: 'copy', patch: { selected: paths, expanded: paths } };
		expect(schemas.session.parse(session)).toEqual(session);
		for (const action of ['add', 'mark-deleted', 'commit']) {
			const review = { wcId: 'copy', action, paths };
			expect(schemas.review.parse(review)).toEqual(review);
		}
		for (const invalid of ['a\nb', 'a\rb', 'a\0b']) {
			expect(schemas.session.safeParse({ wcId: 'copy', patch: { selected: [invalid] } }).success).toBe(false);
			expect(schemas.review.safeParse({ wcId: 'copy', action: 'commit', paths: [invalid] }).success).toBe(false);
		}
	});

	it('preserves explicit optional field resets across JSON serialization', () => {
		const value = schemas.session.parse({ wcId: 'copy', patch: { historyRevision: undefined, historyDiffPath: undefined, historyPreviewOpen: false, draft: '' } });
		expect(JSON.parse(JSON.stringify(nativeInput('session', value)))).toEqual({
			wcId: 'copy',
			patch: { historyRevision: null, historyDiffPath: null, historyPreviewOpen: false, draft: '' },
		});
	});

	it('preserves zero revisions and uses null for commands without arguments', () => {
		expect(nativeInput('state', undefined)).toBeNull();
		expect(nativeInput('rangeDiff', { wcId: 'copy', path: 'README.md', from: 0, to: 'WORKING' })).toEqual({ wcId: 'copy', path: 'README.md', from: 0, to: 'WORKING' });
	});
});
