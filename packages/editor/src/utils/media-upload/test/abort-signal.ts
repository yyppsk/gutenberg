import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { select, dispatch } from '@wordpress/data';
import mediaUpload from '../';

// Unlike `index.jsdom.test.ts`, these tests run the real `uploadMedia()`, to
// follow the signal all the way to the request and the request's rejection all
// the way back. It is loaded from its own module because the package's index
// also loads the media modal and its components, which have no part in this.
//
// They run in the Node environment because the upload builds a `FormData`
// from a `File`, and under jsdom those two come from different
// implementations that do not accept each other.
vi.mock( import( '@wordpress/media-utils' ), async () => ( {
	uploadMedia: (
		await import( '../../../../../media-utils/src/utils/upload-media' )
	).uploadMedia,
} ) );

// The module under test only reaches the stores through `select`/`dispatch`.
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

/**
 * Stands in for the server. It never answers, so only the request's signal can
 * settle it, with the signal's reason, as `fetch` does.
 *
 * @param _input The request URL, unused.
 * @param init   The request options.
 * @return A promise that rejects when the request's signal aborts.
 */
const neverAnswers: typeof globalThis.fetch = ( _input, init ) =>
	new Promise( ( _resolve, reject ) => {
		const signal = init?.signal;
		const rejectWithReason = () => reject( signal?.reason );
		if ( signal?.aborted ) {
			rejectWithReason();
		} else {
			signal?.addEventListener( 'abort', rejectWithReason );
		}
	} );

describe( 'mediaUpload abort signal, down to the request', () => {
	const fetchMock = vi.fn< typeof globalThis.fetch >();

	const transportUpload = ( signal: AbortSignal ) => {
		const callbacks = {
			onError: vi.fn(),
			onFileChange: vi.fn(),
			onSuccess: vi.fn(),
		};
		mediaUpload( {
			filesList: [ new File( [ 'x' ], 'a.png', { type: 'image/png' } ) ],
			isTransportOnly: true,
			signal,
			...callbacks,
		} );
		return callbacks;
	};

	const requestSent = () =>
		vi.waitFor( () => expect( fetchMock ).toHaveBeenCalledTimes( 1 ) );

	// The request has settled once `uploadMedia()` drops the file, which it
	// does right before it reports the rejection.
	const requestSettled = ( onFileChange: ReturnType< typeof vi.fn > ) =>
		vi.waitFor( () => expect( onFileChange ).toHaveBeenCalledWith( [] ) );

	beforeEach( () => {
		fetchMock.mockReset().mockImplementation( neverAnswers );
		vi.stubGlobal( 'fetch', fetchMock );
		// `uploadMedia()` reads this flag from `window`, which Node does not
		// have. The `@wordpress/upload-media` queue, which is what passes a
		// signal, only runs with client-side media processing on.
		vi.stubGlobal( 'window', { __clientSideMediaProcessing: true } );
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

	afterAll( () => {
		vi.unstubAllGlobals();
	} );

	it( 'sends the signal with the upload request', async () => {
		const { signal } = new AbortController();

		transportUpload( signal );
		await requestSent();

		expect( fetchMock.mock.calls[ 0 ][ 1 ]?.signal ).toBe( signal );
	} );

	it( 'settles an upload the caller aborted without an error', async () => {
		const controller = new AbortController();
		const { onError, onFileChange, onSuccess } = transportUpload(
			controller.signal
		);
		await requestSent();

		controller.abort();
		await requestSettled( onFileChange );

		expect( onError ).not.toHaveBeenCalled();
		expect( onSuccess ).not.toHaveBeenCalled();
	} );

	it( 'reports an upload whose signal timed out', async () => {
		const controller = new AbortController();
		const { onError, onFileChange } = transportUpload( controller.signal );
		await requestSent();

		// What a signal from `AbortSignal.timeout()` aborts with.
		controller.abort(
			new DOMException( 'signal timed out', 'TimeoutError' )
		);
		await requestSettled( onFileChange );

		expect( onError ).toHaveBeenCalledTimes( 1 );
		expect( onError ).toHaveBeenCalledWith( 'The request timed out.' );
	} );
} );
