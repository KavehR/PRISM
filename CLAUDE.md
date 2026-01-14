# PRISM Project Guidelines

## Project Overview
PRISM (Platform for Real-time Interactive Scientific Multi-dimensional visualization) is a WebGL-based 3D volumetric data visualization application built with Three.js.

## Testing Protocol
When implementing new features or fixing bugs in HTML5/JavaScript code:

1. **Always test with Playwright MCP** after making changes:
   - Navigate to `http://localhost/prism/prism-app.html`
   - Wait for the application to fully load (splash screen to disappear)
   - Check console messages for errors using `browser_console_messages`
   - Take screenshots to verify visual changes when relevant

2. **Console checking workflow**:
   - After any code change that affects rendering or UI, use Playwright to reload the page
   - Review console output for JavaScript errors, warnings, or failed resource loads
   - Fix any errors found before asking the user to verify

3. **Common test scenarios**:
   - New Project (File > New Project or Ctrl+N)
   - Import Data (File > Import Data or Ctrl+I) with `data/sat_world.bin`
   - Outliner panel (F5) for dataset management
   - History panel (Ctrl+H) for undo/redo
   - Projection switching (Planar/Spherical)
   - Visibility toggles in Outliner

## Key Files
- `prism-app.html` - Main application entry point
- `src/project/` - Project/Dataset management system
- `src/rendering/renderers/VolumeRenderer.js` - Volume rendering
- `src/rendering/renderers/CoastlineRenderer.js` - Coastline overlay
- `src/ui/panels/OutlinerPanel.js` - Dataset browser panel
- `src/ui/panels/HistoryPanel.js` - Undo/redo history panel
- `src/ui/components/ControlPanel.js` - Visualization controls

## Shader Debugging with Spector.js
**IMPORTANT**: When ANY rendering issue occurs (visual artifacts, incorrect output, black screen, missing geometry, wrong colors, shader errors), proactively use Spector.js to capture a frame and inspect the WebGL state before asking the user for more details.

1. **Spector.js is available** at `libs/spectorjs/spector.bundle.js`

2. **To enable Spector.js for debugging**, add this to prism-app.html temporarily:
   ```html
   <script src="libs/spectorjs/spector.bundle.js"></script>
   <script>
       var spector = new SPECTOR.Spector();
       spector.displayUI(); // Shows floating UI to capture frames
   </script>
   ```

3. **What Spector.js captures**:
   - All WebGL draw calls in a frame
   - Shader source code (vertex + fragment)
   - Uniform values at each draw call
   - Texture states and framebuffer contents
   - WebGL state (blending, depth test, etc.)

4. **Common shader debugging workflow**:
   - Add Spector.js script to the page
   - Use Playwright to navigate and trigger the problematic rendering
   - Click "Capture" in Spector UI (or call `spector.captureNextFrame()`)
   - Analyze the captured frame for shader issues
   - Check uniform values, texture bindings, and draw call order

5. **Shader files location**:
   - `src/rendering/shaders/volume.vert` - Volume vertex shader
   - `src/rendering/shaders/volume.frag` - Volume fragment shader (ISO/MIP modes)
   - `src/rendering/shaders/coastline.vert/.frag` - Coastline shaders

## Architecture Notes
- VolumeRenderer visibility is controlled via `setProjection()`, not `.visible`
- CoastlineRenderer visibility is controlled via `setVisible()` method
- Datasets are managed by ProjectManager singleton
- EventBus is used for component communication
- Volume shaders use raymarching for ISO-surface and MIP rendering
