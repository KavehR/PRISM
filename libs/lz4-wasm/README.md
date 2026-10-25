lz4-wasm 0.9.2 (npm, Pascal Seitz; MIT or Apache-2.0: LICENSE_MIT, LICENSE_APACHE), bundled in 2025 with webpack 5 into one ES module.
bundle.js loads aaa0fa5abecadfee8626.module.wasm from its own folder: keep the two side by side.
lz4Worker.js uses it to unpack .lz4 DEM tiles. The build setup was not kept: rebuilding means bundling the package's lz4_wasm.js for the browser again.
