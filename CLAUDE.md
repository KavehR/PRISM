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

## Architecture Notes
- VolumeRenderer visibility is controlled via `setProjection()`, not `.visible`
- CoastlineRenderer visibility is controlled via `setVisible()` method
- Datasets are managed by ProjectManager singleton
- EventBus is used for component communication
