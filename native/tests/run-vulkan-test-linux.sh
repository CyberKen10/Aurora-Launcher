#!/usr/bin/env bash
# Prueba de la capa de Vulkan en Linux con el driver por software (lavapipe) y la
# capa de validación de Khronos. Necesita: g++, libvulkan-dev, mesa-vulkan-drivers,
# vulkan-validationlayers, libx11-dev, xvfb y las cabeceras en native/third_party.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
native="$(dirname "$here")"
out="${1:-$(mktemp -d)}"
mkdir -p "$out/xdg/vulkan/implicit_layer.d"
inc="$native/third_party/Vulkan-Headers/include"

g++ -std=c++17 -O1 -fPIC -shared -fvisibility=hidden -I"$inc" "$native/overlay/vk_layer.cpp" -o "$out/libaurora_vk.so"
g++ -std=c++17 -O1 "$here/vk_game_linux.cpp" -lvulkan -lX11 -o "$out/vk_game"

# el mismo manifiesto que escribe Aurora en Windows (capa implícita con enable_environment)
cat > "$out/xdg/vulkan/implicit_layer.d/aurora_vk_layer.json" <<JSON
{
  "file_format_version": "1.1.2",
  "layer": {
    "name": "VK_LAYER_AURORA_overlay",
    "type": "GLOBAL",
    "library_path": "$out/libaurora_vk.so",
    "library_arch": "64",
    "api_version": "1.3.290",
    "implementation_version": "1",
    "description": "Aurora Launcher (prueba)",
    "functions": {
      "vkGetInstanceProcAddr": "AuroraVk_GetInstanceProcAddr",
      "vkGetDeviceProcAddr": "AuroraVk_GetDeviceProcAddr",
      "vkNegotiateLoaderLayerInterfaceVersion": "AuroraVk_NegotiateLoaderLayerInterfaceVersion"
    },
    "enable_environment": { "AURORA_OVERLAY": "1" },
    "disable_environment": { "DISABLE_AURORA_OVERLAY": "1" }
  }
}
JSON

icd=$(ls /usr/share/vulkan/icd.d/lvp_icd*.json | head -1)
export XDG_DATA_HOME="$out/xdg" VK_ICD_FILENAMES="$icd" VK_INSTANCE_LAYERS=VK_LAYER_KHRONOS_validation
echo "== con AURORA_OVERLAY=1 (debe verse la barra, sin errores de validación)"
AURORA_OVERLAY=1 xvfb-run -a "$out/vk_game"
echo "== sin AURORA_OVERLAY (la capa no debe cargarse)"
if xvfb-run -a "$out/vk_game"; then echo "FALLO: la capa se cargó sin AURORA_OVERLAY"; exit 1; fi
echo "Prueba de Vulkan superada"
