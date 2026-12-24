import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { select, dispatch } from '@wordpress/data';
import { uploadMedia } from '@wordpress/media-utils';
import mediaUpload from '../';
import {
	addFiles,
	getState,
	reset,
} from '../../../components/upload-progress-snackbar/tracker';

vi.mock( import( '@wordpress/media-utils' ), () => ( {
	uploadMedia: vi.fn(),
} ) );

// The module under test only reaches the stores through `select`/`dispatch`,
// so they stand in for the whole data layer here - importing the real editor
// store pulls in most of the editor.
vi.mock( import( '@wordpress/data' ), () => ( {
	select: vi.fn(),
	dispatch: vi.fn(),
} ) );
vi.mock(
	import( '@wordpress/core-data' ),
	() =>
		( {
			store: 'core',
		} ) as unknown as typeof import( '@wordpress/core-data' )
);
vi.mock(
	import( '../../../store' ),
	() =>
		( {
			store: 'core/editor',
		} ) as unknown as typeof import( '../../../store' )
);

function file( name: string ) {
	return new window.File( [ 'x' ], name, { type: 'image/png' } );
}

describe( 'mediaUpload', () => {
	beforeEach( () => {
		reset();
		vi.mocked( uploadMedia ).mockClear();
		vi.mocked( select ).mockReturnValue( {
			getCurrentPost: () => ( { id: 1 } ),
			getEditorSettings: () => ( {} ),
		} as ReturnType< typeof select > );
		vi.mocked( dispatch ).mockReturnValue( {
			receiveEntityRecords: vi.fn(),
			lockPostSaving: vi.fn(),
			unlockPostSaving: vi.fn(),
			lockPostAutosaving: vi.fn(),
			unlockPostAutosaving: vi.fn(),
		} as ReturnType< typeof dispatch > );
	} );

	it( 'uploads a batch when the caller takes more than one file', () => {
		mediaUpload( {
			filesList: [ file( 'a.png' ), file( 'b.png' ) ],
			multiple: true,
		} );

		expect( uploadMedia ).toHaveBeenCalled();
		expect( getState() ).toEqual(
			expect.objectContaining( { total: 2, completed: 0 } )
		);
	} );

	it( 'uploads a single file for a caller that only takes one', () => {
		mediaUpload( {
			filesList: [ file( 'a.png' ) ],
			multiple: false,
		} );

		expect( uploadMedia ).toHaveBeenCalled();
		expect( getState() ).toEqual(
			expect.objectContaining( { total: 1, completed: 0 } )
		);
	} );

	it( 'refuses a batch of more than one file for a caller that only takes one', () => {
		const onError = vi.fn();

		mediaUpload( {
			filesList: [ file( 'a.png' ), file( 'b.png' ), file( 'c.png' ) ],
			multiple: false,
			onError,
		} );

		expect( onError ).toHaveBeenCalledTimes( 1 );
		expect( onError ).toHaveBeenCalledWith(
			'Only one file can be used here.'
		);
		expect( uploadMedia ).not.toHaveBeenCalled();
	} );

	it( 'keeps a refused batch out of the upload progress tracker', () => {
		// `uploadMedia()` reports the refusal as a single error, so registering
		// the batch here would strand the rest of it as "uploading" forever -
		// and the tracker folds every later upload into that stuck session
		// (see gutenberg#82041).
		mediaUpload( {
			filesList: [ file( 'a.png' ), file( 'b.png' ), file( 'c.png' ) ],
			multiple: false,
		} );

		expect( getState() ).toBeNull();

		// The next upload therefore starts a session of its own.
		addFiles( [ 'later.png' ] );
		expect( getState() ).toEqual(
			expect.objectContaining( { total: 1, completed: 0 } )
		);
	} );

	it( 'calls onSuccess with uploaded attachments', () => {
		const onSuccess = vi.fn();

		mediaUpload( {
			filesList: [ file( 'a.png' ) ],
			isTransportOnly: true,
			onSuccess,
		} );

		const uploadArgs = vi.mocked( uploadMedia ).mock.calls[ 0 ][ 0 ];

		uploadArgs.onFileChange?.( [ { url: 'blob:a' } ] );
		expect( onSuccess ).not.toHaveBeenCalled();

		const uploaded = { id: 10, url: 'https://example.com/a.png' };
		uploadArgs.onFileChange?.( [ uploaded ] );
		expect( onSuccess ).toHaveBeenCalledTimes( 1 );
		expect( onSuccess ).toHaveBeenCalledWith( [ uploaded ] );
	} );

	it( 'waits for all files in a batch before calling onSuccess when no placeholders are emitted', () => {
		const onSuccess = vi.fn();

		mediaUpload( {
			filesList: [ file( 'a.png' ), file( 'b.png' ) ],
			onSuccess,
		} );

		const uploadArgs = vi.mocked( uploadMedia ).mock.calls[ 0 ][ 0 ];
		const uploadedA = { id: 10, url: 'https://example.com/a.png' };
		const uploadedB = { id: 11, url: 'https://example.com/b.png' };

		uploadArgs.onFileChange?.( [ uploadedA ] );
		expect( onSuccess ).not.toHaveBeenCalled();

		uploadArgs.onFileChange?.( [ uploadedA, uploadedB ] );
		expect( onSuccess ).toHaveBeenCalledTimes( 1 );
		expect( onSuccess ).toHaveBeenCalledWith( [ uploadedA, uploadedB ] );
	} );

	it( 'calls onSuccess once remaining files finish if another file in the batch fails', () => {
		const onSuccess = vi.fn();
		const onError = vi.fn();

		mediaUpload( {
			filesList: [ file( 'a.png' ), file( 'b.png' ) ],
			onSuccess,
			onError,
		} );

		const uploadArgs = vi.mocked( uploadMedia ).mock.calls[ 0 ][ 0 ];
		const uploadedA = { id: 10, url: 'https://example.com/a.png' };

		uploadArgs.onFileChange?.( [ uploadedA ] );
		expect( onSuccess ).not.toHaveBeenCalled();

		uploadArgs.onFileChange?.( [ uploadedA ] );
		uploadArgs.onError?.( new Error( 'Upload failed' ) );

		expect( onError ).toHaveBeenCalledWith( 'Upload failed' );
		expect( onSuccess ).toHaveBeenCalledTimes( 1 );
		expect( onSuccess ).toHaveBeenCalledWith( [ uploadedA ] );
	} );

	describe( 'abort signal', () => {
		// What `uploadMedia()` reports for a request its signal aborted: the
		// browser's own wording, which is not written for users.
		const abortError = () =>
			new Error( 'signal is aborted without reason' );

		// The editor store's actions, as mocked in `beforeEach`.
		const editorActions = () =>
			dispatch( 'core/editor' ) as Record< string, Mock >;

		it( 'passes the signal on to uploadMedia', () => {
			const { signal } = new AbortController();

			mediaUpload( {
				filesList: [ file( 'a.png' ) ],
				isTransportOnly: true,
				signal,
			} );

			expect( uploadMedia ).toHaveBeenCalledWith(
				expect.objectContaining( { signal } )
			);
		} );

		it( 'does not report a transport upload the caller aborted as an error', () => {
			const controller = new AbortController();
			const onError = vi.fn();
			const onSuccess = vi.fn();
			const onFileChange = vi.fn();

			mediaUpload( {
				filesList: [ file( 'a.png' ) ],
				isTransportOnly: true,
				signal: controller.signal,
				onError,
				onSuccess,
				onFileChange,
			} );

			const uploadArgs = vi.mocked( uploadMedia ).mock.calls[ 0 ][ 0 ];

			// `uploadMedia()` settles an aborted request the way it settles a
			// failed one: it drops the file, then reports the rejection.
			controller.abort();
			uploadArgs.onFileChange?.( [] );
			uploadArgs.onError?.( abortError() );

			expect( onError ).not.toHaveBeenCalled();
			expect( onSuccess ).not.toHaveBeenCalled();
			expect( onFileChange ).toHaveBeenLastCalledWith( [] );
			// A transport call never locks saving or tracks its files.
			expect( editorActions().lockPostSaving ).not.toHaveBeenCalled();
			expect( getState() ).toBeNull();
		} );

		it( 'still reports an upload that fails while its signal is not aborted', () => {
			const { signal } = new AbortController();
			const onError = vi.fn();

			mediaUpload( {
				filesList: [ file( 'a.png' ) ],
				isTransportOnly: true,
				signal,
				onError,
			} );

			const uploadArgs = vi.mocked( uploadMedia ).mock.calls[ 0 ][ 0 ];
			uploadArgs.onError?.( new Error( 'Upload failed' ) );

			expect( onError ).toHaveBeenCalledTimes( 1 );
			expect( onError ).toHaveBeenCalledWith( 'Upload failed' );
		} );

		it( 'releases the save lock and the progress tracker when an upload is aborted', () => {
			const controller = new AbortController();
			const onError = vi.fn();
			const {
				lockPostSaving,
				unlockPostSaving,
				lockPostAutosaving,
				unlockPostAutosaving,
			} = editorActions();

			mediaUpload( {
				filesList: [ file( 'a.png' ) ],
				signal: controller.signal,
				onError,
			} );

			expect( getState() ).toEqual(
				expect.objectContaining( { total: 1, completed: 0 } )
			);

			const uploadArgs = vi.mocked( uploadMedia ).mock.calls[ 0 ][ 0 ];
			controller.abort();
			uploadArgs.onFileChange?.( [] );
			uploadArgs.onError?.( abortError() );

			expect( onError ).not.toHaveBeenCalled();
			// The lock taken for this upload is the one released.
			expect( unlockPostSaving ).toHaveBeenCalledWith(
				lockPostSaving.mock.calls[ 0 ][ 0 ]
			);
			expect( unlockPostAutosaving ).toHaveBeenCalledWith(
				lockPostAutosaving.mock.calls[ 0 ][ 0 ]
			);
			expect( getState() ).toBeNull();
		} );

		it( 'calls onSuccess with the files that finished before the rest were aborted', () => {
			const controller = new AbortController();
			const onError = vi.fn();
			const onSuccess = vi.fn();

			mediaUpload( {
				filesList: [ file( 'a.png' ), file( 'b.png' ) ],
				signal: controller.signal,
				onError,
				onSuccess,
			} );

			const uploadArgs = vi.mocked( uploadMedia ).mock.calls[ 0 ][ 0 ];
			const uploadedA = { id: 10, url: 'https://example.com/a.png' };

			uploadArgs.onFileChange?.( [ uploadedA, { url: 'blob:b' } ] );
			controller.abort();
			uploadArgs.onFileChange?.( [ uploadedA ] );
			uploadArgs.onError?.( abortError() );

			expect( onError ).not.toHaveBeenCalled();
			expect( onSuccess ).toHaveBeenCalledTimes( 1 );
			expect( onSuccess ).toHaveBeenCalledWith( [ uploadedA ] );
		} );

		it( 'does not start an upload whose signal is already aborted', () => {
			const controller = new AbortController();
			controller.abort();
			const onError = vi.fn();
			const onFileChange = vi.fn();

			mediaUpload( {
				filesList: [ file( 'a.png' ) ],
				signal: controller.signal,
				onError,
				onFileChange,
			} );

			expect( uploadMedia ).not.toHaveBeenCalled();
			expect( onError ).not.toHaveBeenCalled();
			expect( onFileChange ).not.toHaveBeenCalled();
			expect( editorActions().lockPostSaving ).not.toHaveBeenCalled();
			expect( getState() ).toBeNull();
		} );

		describe( 'timed out', () => {
			// What a signal from `AbortSignal.timeout()` aborts with. It is
			// `aborted` like a cancelled one, but nobody cancelled the upload.
			const timedOutSignal = () => {
				const controller = new AbortController();
				controller.abort(
					new DOMException( 'signal timed out', 'TimeoutError' )
				);
				return controller.signal;
			};

			it( 'starts an upload whose signal has already timed out', () => {
				const signal = timedOutSignal();

				mediaUpload( {
					filesList: [ file( 'a.png' ) ],
					isTransportOnly: true,
					signal,
				} );

				// Its request fails at once, and `uploadMedia()` reports that.
				expect( uploadMedia ).toHaveBeenCalledWith(
					expect.objectContaining( { signal } )
				);
			} );

			it( 'reports an upload that timed out as an error', () => {
				const controller = new AbortController();
				const onError = vi.fn();

				mediaUpload( {
					filesList: [ file( 'a.png' ) ],
					isTransportOnly: true,
					signal: controller.signal,
					onError,
				} );

				const uploadArgs =
					vi.mocked( uploadMedia ).mock.calls[ 0 ][ 0 ];
				controller.abort(
					new DOMException( 'signal timed out', 'TimeoutError' )
				);
				uploadArgs.onFileChange?.( [] );
				// The message `apiFetch` gives a request that timed out.
				uploadArgs.onError?.( new Error( 'The request timed out.' ) );

				expect( onError ).toHaveBeenCalledTimes( 1 );
				expect( onError ).toHaveBeenCalledWith(
					'The request timed out.'
				);
			} );
		} );
	} );
} );
