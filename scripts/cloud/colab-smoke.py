#!/usr/bin/env python3
"""Small real CUDA job; writes a receipt for Colab bridge end-to-end validation."""
import json
import os
from pathlib import Path

import torch

if not torch.cuda.is_available():
    raise RuntimeError("CUDA is unavailable; refusing CPU fallback")
left = torch.eye(256, device="cuda")
right = torch.ones((256, 256), device="cuda")
actual = left @ right
torch.cuda.synchronize()
if not torch.equal(actual, right):
    raise RuntimeError("GPU matrix multiplication produced an unexpected result")
receipt = {
    "device": torch.cuda.get_device_name(0),
    "cuda": torch.version.cuda,
    "torch": torch.__version__,
    "operation": "256x256 CUDA identity matrix multiplication",
    "verified": True,
}
output = Path(os.environ["SVGVIDEO_COLAB_OUTPUT_DIR"])
(output / "gpu-smoke.json").write_text(json.dumps(receipt, indent=2) + "\n")
print(json.dumps(receipt))
