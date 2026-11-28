# Brand templates in Video Master

In the Director's Style Pack Gallery, open **Template and brand**. Choose a brand intro or outro, enter the copy, and apply a style to the selected shot. To reuse an identity, choose **Create a brand kit**, name it, and set its colors. Import a licensed raster logo or font, or select an asset already stored in the project. Applying the template saves the kit and shot revision together. A second shot can select the saved kit.

OpenMotion's [template guide](https://github.com/nexu-io/openmotion/blob/4698dc2c3d601053ed2ed6db66582e01217237e9/shared/template-guide.ts) declares which text and color parameters a viewer can replace. Its [welcome template](https://github.com/nexu-io/openmotion/blob/4698dc2c3d601053ed2ed6db66582e01217237e9/template-library/openmotion-welcome/TEMPLATE.md) also exposes the logo and font. Video Master implements this behavior with its native style packs, project asset store, revision checks and Remotion composition.

| Native brand intro                            | Native brand outro                            |
| --------------------------------------------- | --------------------------------------------- |
| ![Northline Audio intro](northline-intro.png) | ![Northline Audio outro](northline-outro.png) |

The two 1280 × 720 examples use the same sample identity. The separate pixel regression uses a small test font and a solid red mark so their effects can be measured independently. At frame 29 the logo adds 2,704 red pixels. With the logo present, selecting the test font changes the white pixel count from 1,177 to 2,862. Repeating the combined render produces the same frame hash. [Measured frames](frames.json)

Run the template and persistence checks with `pnpm exec vitest run packages/core/src/style-pack/template.test.ts apps/mcp-server/test/integration/fp18-workbench-operations.test.ts`. The real browser checks live in `packages/renderer-remotion/src/style-library-full.integration.test.ts`.
