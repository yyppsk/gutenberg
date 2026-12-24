import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MediaPlaceholder } from '../';

const mediaUpload = vi.hoisted( () => vi.fn() );

// Every `useSelect` in the tree gets the upload setting, which also makes
// `MediaUploadCheck` render the drop zone.
// @ts-expect-error The `useSelect` mock returns only the upload setting.
vi.mock( import( '@wordpress/data' ), async ( importOriginal ) => ( {
	...( await importOriginal() ),
	useSelect: () => ( { mediaUpload } ),
} ) );

/**
 * Creates the data of a drag that carries blocks, like a block dragged from
 * the inserter.
 *
 * @param blocks The dragged blocks.
 */
function createBlocksDataTransfer(
	blocks: Array< { name: string; attributes: Record< string, unknown > } >
) {
	return {
		types: [
			'wp-blocks',
			...blocks.map( ( { name } ) => `wp-block:${ name }` ),
		],
		files: [],
		items: [],
		getData: ( format: string ) =>
			format === 'wp-blocks' ? JSON.stringify( { blocks } ) : '',
	};
}

describe( 'MediaPlaceholder blocks drop', () => {
	afterEach( () => {
		vi.unstubAllGlobals();
		mediaUpload.mockReset();
	} );

	it( 'reports a failed upload of a dropped media block', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue( {
				blob: () =>
					Promise.resolve(
						new Blob( [ 'a' ], { type: 'image/png' } )
					),
			} )
		);
		// A failed upload removes the temporary file from the list, then
		// reports the error.
		mediaUpload.mockImplementation( ( { onFileChange, onError } ) => {
			onFileChange( [ { url: 'blob:a' } ] );
			onFileChange( [] );
			onError( 'Upload failed.' );
		} );
		const onError = vi.fn();
		const onSelect = vi.fn();

		render(
			<MediaPlaceholder
				allowedTypes={ [ 'image' ] }
				disableMediaButtons
				onError={ onError }
				onSelect={ onSelect }
			/>
		);

		fireEvent.drop( screen.getByText( 'Drop files to upload' ), {
			dataTransfer: createBlocksDataTransfer( [
				{
					name: 'core/image',
					attributes: { url: 'https://example.com/a.png' },
				},
			] ),
		} );

		await waitFor( () =>
			expect( onError ).toHaveBeenCalledExactlyOnceWith(
				'Upload failed.'
			)
		);
		// Let the rest of the drop handler run.
		await new Promise( ( resolve ) => setTimeout( resolve, 0 ) );

		expect( mediaUpload ).toHaveReturnedTimes( 1 );
		expect( onSelect ).not.toHaveBeenCalled();
	} );
} );
