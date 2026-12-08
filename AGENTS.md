# Boreal Studio development

- Preserve the versioned scene as the source of truth. Editor state, Tauri state and renderer internals stay outside the project manifest. Validate imported data and project files at their boundaries.
- Keep application and desktop APIs out of the shared scene, animation, geography and renderer packages. Coordinates in project files are WGS 84 longitude/latitude pairs.
- Evaluate animation from an integer frame and rational frame rate. Use the same renderer for preview and final output. Draw editor-only UI outside the export canvas.
- Pin geographic source versions and record redistribution terms and attribution. Refresh the starter data with `node tools/build-catalog.mjs`, and keep the editor usable offline.
- Run `npm run check`, `npm test`, and the relevant Playwright or Cargo integration tests before handing off changes. Document differences between tested and intended platforms.
- When interacting with Cloudflare, use the `cf` CLI unless the project has a Wrangler configuration file.
