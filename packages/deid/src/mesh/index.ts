// Surface meshes (WP-90): STL, PLY and OBJ read for viewers, and de-identified for upload.
export { deidentifyMesh, MESH_RISK, type MeshDeid } from "./deid.ts";
export {
  MAX_VERTICES,
  type Mesh,
  type MeshFormat,
  meshFormat,
  meshStructure,
  readMesh,
} from "./read.ts";
