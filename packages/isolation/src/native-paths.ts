// FP30-FIX-01-runtime-roots — locations of the host-owned native runtime assets.
//
// The sandbox's native assets ship next to this package (`packages/isolation/native`):
// the Windows helper source and the Python decoder runtime adapter. Hosts that
// launch an interpreted decoder add the adapter's directory to the decoder
// `runtimeRoots` so the container can read it.
import { fileURLToPath } from "node:url";

/** Absolute path of the Windows sandbox helper source (host compiles it). */
export function sandboxHelperSourcePath(): string {
  return fileURLToPath(new URL("../native/SandboxHelper.cs", import.meta.url));
}

/** Absolute path of the host-owned Python decoder runtime adapter. */
export function pythonDecoderLauncherPath(): string {
  return fileURLToPath(new URL("../native/fp30_python_decoder_launcher.py", import.meta.url));
}
