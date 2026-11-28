// @motion/test-support — shared test infrastructure.
//
// N02-07 adds the project-state fixtures under ./fixtures/project-state/ so that
// N03/N05/N06/N08 integration tests can reuse a migrated test database and a
// schema-valid minimal Project/Shot (node document §9).
export {
  FIXTURE_ASSET_HASH,
  FIXTURE_COMPOSITION,
  FIXTURE_PROJECT_ID,
  buildMinimalProjectInput,
  buildMinimalShotInput,
  createTestDbConnection,
  disposeTestDbConnection,
} from "./fixtures/project-state/index.js";
