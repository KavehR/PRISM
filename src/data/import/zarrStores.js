/**
 * zarrStores.js - The Zarr stores among the files of a folder picked in
 * Import Data, or of a zip (zipEntries.js): each folder holding Zarr
 * metadata (.zmetadata, .zgroup, .zarray, zarr.json) none of whose parent
 * folders does; its groups and arrays are inside it.
 */

const METADATA = /(^|\/)(\.zmetadata|\.zgroup|\.zarray|zarr\.json)$/;

/**
 * @param {Map<string, File>} fileMap - Path (with /) → file, as the folder picker gives them (or a
 *   zip's entries); its `folder`, when given, names the folder picked (a store picked itself) or the zip
 * @returns {{root: string, name: string, files: Map<string, File>}[]} Each store: its folder,
 *   its name, its files by their key in the store
 */
export function zarrStores(fileMap) {
    const folders = new Set();
    for (const path of fileMap.keys()) {
        const m = path.match(METADATA);
        if (m) folders.add(path.slice(0, m.index));
    }
    const inside = (folder, parent) => folder !== parent && (parent === '' || folder.startsWith(`${parent}/`));
    const roots = [...folders].filter((folder) => ![...folders].some((parent) => inside(folder, parent)));
    return roots.map((root) => {
        const prefix = root ? `${root}/` : '';
        const files = new Map();
        for (const [path, file] of fileMap) if (path.startsWith(prefix)) files.set(path.slice(prefix.length), file);
        return { root, name: root.split('/').pop() || fileMap.folder || 'Zarr store', files };
    });
}
