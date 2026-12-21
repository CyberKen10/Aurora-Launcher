// Barra rápida de Aurora dentro de juegos Vulkan.
//
// Es una capa de Vulkan (el mismo mecanismo que usan Steam, OBS o RivaTuner).
// Aurora la registra en Windows con "enable_environment": solo se carga en los
// juegos que Aurora abre con la barra dentro del juego activada (variable
// AURORA_OVERLAY=1); el resto de programas ni la ven.
//
// Cuando la barra está abierta, en vkQueuePresentKHR se copia (con escalado) el
// último fotograma de la barra sobre la imagen del juego, en la propia GPU, justo
// antes de mostrarla. No necesita shaders: usa vkCmdBlitImage.

#define VK_NO_PROTOTYPES
#include <vulkan/vulkan.h>
#include <vulkan/vk_layer.h>

#include "shared.h"
#ifdef _WIN32
#include "input_block.h"
#include "MinHook.h"
#endif

#include <mutex>
#include <unordered_map>
#include <vector>

#ifdef _WIN32
#define AURORA_EXPORT extern "C" __declspec(dllexport)
#else
#define AURORA_EXPORT extern "C" __attribute__((visibility("default")))
#endif

namespace {

template <typename T> void* dkey(T h) { return *(void**)h; }

struct InstData {
  VkInstance instance;
  PFN_vkGetInstanceProcAddr gipa;
  PFN_vkDestroyInstance DestroyInstance;
  PFN_vkGetPhysicalDeviceMemoryProperties GetMemoryProperties;
  PFN_vkGetPhysicalDeviceFormatProperties GetFormatProperties;
  PFN_vkGetPhysicalDeviceQueueFamilyProperties GetQueueFamilyProperties;
  PFN_vkGetPhysicalDeviceSurfaceCapabilitiesKHR GetSurfaceCapabilities;
};

#define DEV_FUNCS(X) \
  X(DestroyDevice) X(GetDeviceQueue) X(GetDeviceQueue2) X(CreateSwapchainKHR) X(DestroySwapchainKHR) \
  X(GetSwapchainImagesKHR) X(QueuePresentKHR) X(CreateCommandPool) X(DestroyCommandPool) \
  X(AllocateCommandBuffers) X(FreeCommandBuffers) X(BeginCommandBuffer) X(EndCommandBuffer) \
  X(ResetCommandBuffer) X(CmdPipelineBarrier) X(CmdBlitImage) X(CmdCopyBufferToImage) X(QueueSubmit) \
  X(CreateFence) X(DestroyFence) X(WaitForFences) X(ResetFences) X(CreateSemaphore) X(DestroySemaphore) \
  X(CreateBuffer) X(DestroyBuffer) X(GetBufferMemoryRequirements) X(AllocateMemory) X(FreeMemory) \
  X(BindBufferMemory) X(MapMemory) X(UnmapMemory) X(CreateImage) X(DestroyImage) \
  X(GetImageMemoryRequirements) X(BindImageMemory)

struct DevData {
  VkDevice device;
  VkPhysicalDevice phys;
  InstData* inst;
  PFN_vkGetDeviceProcAddr gdpa;
  PFN_vkSetDeviceLoaderData setLoaderData;
  VkPhysicalDeviceMemoryProperties mem;
  std::vector<VkQueueFamilyProperties> families;
  std::unordered_map<VkQueue, uint32_t> queueFamily;
  std::unordered_map<uint32_t, VkCommandPool> pools;
#define DECL(n) PFN_vk##n n = nullptr;
  DEV_FUNCS(DECL)
#undef DECL
};

struct Slot {
  VkCommandBuffer cmd = VK_NULL_HANDLE;
  uint32_t family = UINT32_MAX;
  VkFence fence = VK_NULL_HANDLE;
  VkSemaphore sem = VK_NULL_HANDLE;
  bool pending = false;
};

struct SwapData {
  DevData* dev = nullptr;
  VkSwapchainKHR swapchain = VK_NULL_HANDLE;
  VkFormat format = VK_FORMAT_UNDEFINED;
  VkExtent2D extent = {};
  bool ok = false;
  std::vector<VkImage> images;
  std::vector<Slot> slots;
  // fotograma de la barra
  VkBuffer staging = VK_NULL_HANDLE;
  VkDeviceMemory stagingMem = VK_NULL_HANDLE;
  uint8_t* stagingPtr = nullptr;
  VkImage ovImage = VK_NULL_HANDLE;
  VkDeviceMemory ovMem = VK_NULL_HANDLE;
  VkFormat ovFormat = VK_FORMAT_UNDEFINED;
  uint32_t ovW = 0, ovH = 0;
  bool ovInit = false;  // ya tiene contenido (layout TRANSFER_SRC)
  bool ovDirty = false; // hay que copiar el staging a la imagen
  uint32_t lastSeq = 0xFFFFFFFFu;
  bool hasFrame = false;
};

std::mutex g_lock;
std::unordered_map<void*, InstData*> g_inst;
std::unordered_map<void*, DevData*> g_dev;
std::unordered_map<VkSwapchainKHR, SwapData*> g_swap;

InstData* instOf(void* k) { std::lock_guard<std::mutex> l(g_lock); auto it = g_inst.find(k); return it == g_inst.end() ? nullptr : it->second; }
DevData* devOf(void* k) { std::lock_guard<std::mutex> l(g_lock); auto it = g_dev.find(k); return it == g_dev.end() ? nullptr : it->second; }
SwapData* swapOf(VkSwapchainKHR s) { std::lock_guard<std::mutex> l(g_lock); auto it = g_swap.find(s); return it == g_swap.end() ? nullptr : it->second; }

bool isSrgbOrFloat(VkFormat f) {
  switch (f) {
    case VK_FORMAT_B8G8R8A8_SRGB: case VK_FORMAT_R8G8B8A8_SRGB: case VK_FORMAT_A8B8G8R8_SRGB_PACK32:
    case VK_FORMAT_R16G16B16A16_SFLOAT: case VK_FORMAT_B10G11R11_UFLOAT_PACK32:
      return true;
    default:
      return false;
  }
}

int32_t memType(DevData* d, uint32_t bits, VkMemoryPropertyFlags want) {
  for (uint32_t i = 0; i < d->mem.memoryTypeCount; i++)
    if ((bits & (1u << i)) && (d->mem.memoryTypes[i].propertyFlags & want) == want) return (int32_t)i;
  return -1;
}

void waitSlots(SwapData* s) {
  DevData* d = s->dev;
  for (Slot& sl : s->slots) {
    if (sl.pending) {
      d->WaitForFences(d->device, 1, &sl.fence, VK_TRUE, 2000000000ull);
      sl.pending = false;
    }
  }
}

void destroyOverlayImage(SwapData* s) {
  DevData* d = s->dev;
  if (s->stagingPtr) { d->UnmapMemory(d->device, s->stagingMem); s->stagingPtr = nullptr; }
  if (s->staging) { d->DestroyBuffer(d->device, s->staging, nullptr); s->staging = VK_NULL_HANDLE; }
  if (s->stagingMem) { d->FreeMemory(d->device, s->stagingMem, nullptr); s->stagingMem = VK_NULL_HANDLE; }
  if (s->ovImage) { d->DestroyImage(d->device, s->ovImage, nullptr); s->ovImage = VK_NULL_HANDLE; }
  if (s->ovMem) { d->FreeMemory(d->device, s->ovMem, nullptr); s->ovMem = VK_NULL_HANDLE; }
  s->ovW = s->ovH = 0;
  s->ovInit = s->ovDirty = s->hasFrame = false;
  s->lastSeq = 0xFFFFFFFFu;
}

void destroySwap(SwapData* s) {
  DevData* d = s->dev;
  waitSlots(s);
  for (Slot& sl : s->slots) {
    if (sl.cmd) {
      auto it = d->pools.find(sl.family);
      if (it != d->pools.end()) d->FreeCommandBuffers(d->device, it->second, 1, &sl.cmd);
    }
    if (sl.fence) d->DestroyFence(d->device, sl.fence, nullptr);
    if (sl.sem) d->DestroySemaphore(d->device, sl.sem, nullptr);
  }
  s->slots.clear();
  destroyOverlayImage(s);
}

// Crea el buffer de subida y la imagen de la barra para un tamaño w x h
bool ensureOverlayImage(SwapData* s, uint32_t w, uint32_t h) {
  if (s->ovImage && s->ovW == w && s->ovH == h) return true;
  DevData* d = s->dev;
  waitSlots(s);
  destroyOverlayImage(s);

  VkDeviceSize size = (VkDeviceSize)w * h * 4;
  VkBufferCreateInfo bi = { VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO };
  bi.size = size;
  bi.usage = VK_BUFFER_USAGE_TRANSFER_SRC_BIT;
  bi.sharingMode = VK_SHARING_MODE_EXCLUSIVE;
  if (d->CreateBuffer(d->device, &bi, nullptr, &s->staging) != VK_SUCCESS) return false;
  VkMemoryRequirements mr;
  d->GetBufferMemoryRequirements(d->device, s->staging, &mr);
  int32_t mt = memType(d, mr.memoryTypeBits, VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT);
  if (mt < 0) { destroyOverlayImage(s); return false; }
  VkMemoryAllocateInfo ai = { VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO };
  ai.allocationSize = mr.size;
  ai.memoryTypeIndex = (uint32_t)mt;
  if (d->AllocateMemory(d->device, &ai, nullptr, &s->stagingMem) != VK_SUCCESS) { destroyOverlayImage(s); return false; }
  d->BindBufferMemory(d->device, s->staging, s->stagingMem, 0);
  if (d->MapMemory(d->device, s->stagingMem, 0, VK_WHOLE_SIZE, 0, (void**)&s->stagingPtr) != VK_SUCCESS) { destroyOverlayImage(s); return false; }

  // sRGB si la imagen del juego es sRGB o HDR (la GPU convierte al copiar); si no, tal cual
  s->ovFormat = isSrgbOrFloat(s->format) ? VK_FORMAT_B8G8R8A8_SRGB : VK_FORMAT_B8G8R8A8_UNORM;
  VkImageCreateInfo ii = { VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO };
  ii.imageType = VK_IMAGE_TYPE_2D;
  ii.format = s->ovFormat;
  ii.extent = { w, h, 1 };
  ii.mipLevels = 1;
  ii.arrayLayers = 1;
  ii.samples = VK_SAMPLE_COUNT_1_BIT;
  ii.tiling = VK_IMAGE_TILING_OPTIMAL;
  ii.usage = VK_IMAGE_USAGE_TRANSFER_SRC_BIT | VK_IMAGE_USAGE_TRANSFER_DST_BIT;
  ii.sharingMode = VK_SHARING_MODE_EXCLUSIVE;
  ii.initialLayout = VK_IMAGE_LAYOUT_UNDEFINED;
  if (d->CreateImage(d->device, &ii, nullptr, &s->ovImage) != VK_SUCCESS) { destroyOverlayImage(s); return false; }
  d->GetImageMemoryRequirements(d->device, s->ovImage, &mr);
  mt = memType(d, mr.memoryTypeBits, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT);
  if (mt < 0) mt = memType(d, mr.memoryTypeBits, 0);
  if (mt < 0) { destroyOverlayImage(s); return false; }
  ai.allocationSize = mr.size;
  ai.memoryTypeIndex = (uint32_t)mt;
  if (d->AllocateMemory(d->device, &ai, nullptr, &s->ovMem) != VK_SUCCESS) { destroyOverlayImage(s); return false; }
  d->BindImageMemory(d->device, s->ovImage, s->ovMem, 0);
  s->ovW = w;
  s->ovH = h;
  return true;
}

struct VkUpload { SwapData* s; };
int vkPrepare(void* p, uint32_t w, uint32_t h) {
  SwapData* s = ((VkUpload*)p)->s;
  if (!ensureOverlayImage(s, w, h)) return 0;
  waitSlots(s); // la GPU puede estar leyendo el buffer de subida
  return 1;
}
void vkCopyRow(void* p, uint32_t row, const uint8_t* src, uint32_t bytes) {
  SwapData* s = ((VkUpload*)p)->s;
  memcpy(s->stagingPtr + (size_t)row * s->ovW * 4, src, bytes);
}

VkCommandPool poolFor(DevData* d, uint32_t family) {
  auto it = d->pools.find(family);
  if (it != d->pools.end()) return it->second;
  VkCommandPoolCreateInfo ci = { VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO };
  ci.flags = VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT;
  ci.queueFamilyIndex = family;
  VkCommandPool pool = VK_NULL_HANDLE;
  if (d->CreateCommandPool(d->device, &ci, nullptr, &pool) != VK_SUCCESS) return VK_NULL_HANDLE;
  d->pools[family] = pool;
  return pool;
}

bool ensureSlot(SwapData* s, uint32_t idx, uint32_t family) {
  DevData* d = s->dev;
  if (s->slots.size() < s->images.size()) s->slots.resize(s->images.size());
  if (idx >= s->slots.size()) return false;
  Slot& sl = s->slots[idx];
  if (sl.pending) {
    d->WaitForFences(d->device, 1, &sl.fence, VK_TRUE, 2000000000ull);
    sl.pending = false;
  }
  if (sl.cmd && sl.family != family) {
    d->FreeCommandBuffers(d->device, d->pools[sl.family], 1, &sl.cmd);
    sl.cmd = VK_NULL_HANDLE;
  }
  if (!sl.cmd) {
    VkCommandPool pool = poolFor(d, family);
    if (!pool) return false;
    VkCommandBufferAllocateInfo ai = { VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO };
    ai.commandPool = pool;
    ai.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY;
    ai.commandBufferCount = 1;
    if (d->AllocateCommandBuffers(d->device, &ai, &sl.cmd) != VK_SUCCESS) { sl.cmd = VK_NULL_HANDLE; return false; }
    // los objetos que crea la capa necesitan los datos del cargador de Vulkan
    if (d->setLoaderData) d->setLoaderData(d->device, sl.cmd);
    else *(void**)sl.cmd = *(void**)d->device;
    sl.family = family;
  }
  if (!sl.fence) {
    VkFenceCreateInfo fi = { VK_STRUCTURE_TYPE_FENCE_CREATE_INFO };
    if (d->CreateFence(d->device, &fi, nullptr, &sl.fence) != VK_SUCCESS) return false;
  }
  if (!sl.sem) {
    VkSemaphoreCreateInfo si = { VK_STRUCTURE_TYPE_SEMAPHORE_CREATE_INFO };
    if (d->CreateSemaphore(d->device, &si, nullptr, &sl.sem) != VK_SUCCESS) return false;
  }
  return true;
}

void imageBarrier(DevData* d, VkCommandBuffer cmd, VkImage img, VkImageLayout from, VkImageLayout to, VkAccessFlags srcA,
                  VkAccessFlags dstA, VkPipelineStageFlags srcS, VkPipelineStageFlags dstS) {
  VkImageMemoryBarrier b = { VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER };
  b.srcAccessMask = srcA;
  b.dstAccessMask = dstA;
  b.oldLayout = from;
  b.newLayout = to;
  b.srcQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
  b.dstQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
  b.image = img;
  b.subresourceRange = { VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, 0, 1 };
  d->CmdPipelineBarrier(cmd, srcS, dstS, 0, 0, nullptr, 0, nullptr, 1, &b);
}

// Graba y envía la copia de la barra sobre la imagen imageIndex. Devuelve el semáforo
// que hay que esperar antes de mostrarla, o VK_NULL_HANDLE si no se ha dibujado.
VkSemaphore drawOverlay(SwapData* s, VkQueue queue, uint32_t imageIndex, const VkPresentInfoKHR* info, AuroraShm* shm) {
  DevData* d = s->dev;
  uint32_t family;
  {
    std::lock_guard<std::mutex> l(g_lock);
    auto it = d->queueFamily.find(queue);
    if (it == d->queueFamily.end()) return VK_NULL_HANDLE;
    family = it->second;
  }
  // copiar con escalado necesita una cola gráfica
  if (family >= d->families.size() || !(d->families[family].queueFlags & VK_QUEUE_GRAPHICS_BIT)) return VK_NULL_HANDLE;
  if (imageIndex >= s->images.size()) return VK_NULL_HANDLE;

  VkUpload up = { s };
  uint32_t w = 0, h = 0;
  if (aurora_read_frame(shm, &s->lastSeq, &w, &h, vkPrepare, vkCopyRow, &up)) {
    s->hasFrame = true;
    s->ovDirty = true;
  }
  if (!s->hasFrame || !s->ovImage) return VK_NULL_HANDLE;
  if (!ensureSlot(s, imageIndex, family)) return VK_NULL_HANDLE;
  Slot& sl = s->slots[imageIndex];
  VkCommandBuffer cmd = sl.cmd;

  d->ResetCommandBuffer(cmd, 0);
  VkCommandBufferBeginInfo bi = { VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO };
  bi.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
  if (d->BeginCommandBuffer(cmd, &bi) != VK_SUCCESS) return VK_NULL_HANDLE;

  if (s->ovDirty) {
    imageBarrier(d, cmd, s->ovImage, s->ovInit ? VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL : VK_IMAGE_LAYOUT_UNDEFINED,
                 VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, VK_ACCESS_TRANSFER_READ_BIT, VK_ACCESS_TRANSFER_WRITE_BIT,
                 VK_PIPELINE_STAGE_TRANSFER_BIT, VK_PIPELINE_STAGE_TRANSFER_BIT);
    VkBufferImageCopy c = {};
    c.imageSubresource = { VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1 };
    c.imageExtent = { s->ovW, s->ovH, 1 };
    d->CmdCopyBufferToImage(cmd, s->staging, s->ovImage, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, 1, &c);
    imageBarrier(d, cmd, s->ovImage, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL,
                 VK_ACCESS_TRANSFER_WRITE_BIT, VK_ACCESS_TRANSFER_READ_BIT, VK_PIPELINE_STAGE_TRANSFER_BIT,
                 VK_PIPELINE_STAGE_TRANSFER_BIT);
    s->ovDirty = false;
    s->ovInit = true;
  }

  VkImage dst = s->images[imageIndex];
  imageBarrier(d, cmd, dst, VK_IMAGE_LAYOUT_PRESENT_SRC_KHR, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, 0,
               VK_ACCESS_TRANSFER_WRITE_BIT, VK_PIPELINE_STAGE_TRANSFER_BIT, VK_PIPELINE_STAGE_TRANSFER_BIT);
  // la barra ocupa todo el alto, pegada a la izquierda
  uint32_t dh = s->extent.height;
  uint32_t dw = (uint32_t)((double)s->ovW * dh / s->ovH + 0.5);
  if (dw > s->extent.width) dw = s->extent.width;
  VkImageBlit blit = {};
  blit.srcSubresource = { VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1 };
  blit.srcOffsets[1] = { (int32_t)s->ovW, (int32_t)s->ovH, 1 };
  blit.dstSubresource = { VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1 };
  blit.dstOffsets[1] = { (int32_t)dw, (int32_t)dh, 1 };
  d->CmdBlitImage(cmd, s->ovImage, VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL, dst, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, 1, &blit,
                  VK_FILTER_LINEAR);
  imageBarrier(d, cmd, dst, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, VK_IMAGE_LAYOUT_PRESENT_SRC_KHR, VK_ACCESS_TRANSFER_WRITE_BIT, 0,
               VK_PIPELINE_STAGE_TRANSFER_BIT, VK_PIPELINE_STAGE_BOTTOM_OF_PIPE_BIT);
  if (d->EndCommandBuffer(cmd) != VK_SUCCESS) return VK_NULL_HANDLE;

  std::vector<VkPipelineStageFlags> stages(info->waitSemaphoreCount, VK_PIPELINE_STAGE_TRANSFER_BIT);
  VkSubmitInfo si = { VK_STRUCTURE_TYPE_SUBMIT_INFO };
  si.waitSemaphoreCount = info->waitSemaphoreCount;
  si.pWaitSemaphores = info->pWaitSemaphores;
  si.pWaitDstStageMask = stages.empty() ? nullptr : stages.data();
  si.commandBufferCount = 1;
  si.pCommandBuffers = &cmd;
  si.signalSemaphoreCount = 1;
  si.pSignalSemaphores = &sl.sem;
  d->ResetFences(d->device, 1, &sl.fence);
  if (d->QueueSubmit(queue, 1, &si, sl.fence) != VK_SUCCESS) return VK_NULL_HANDLE;
  sl.pending = true;
  shm->drawnSeq = s->lastSeq;
  return sl.sem;
}

// ---------------- funciones interceptadas ----------------

VKAPI_ATTR VkResult VKAPI_CALL QueuePresentKHR(VkQueue queue, const VkPresentInfoKHR* info) {
  DevData* d = devOf(dkey(queue));
  if (!d) return VK_ERROR_DEVICE_LOST;
  AuroraShm* shm = aurora_shm();
  if (shm && info && info->swapchainCount) {
    SwapData* first = swapOf(info->pSwapchains[0]);
    if (first) aurora_heartbeat(shm, first->ok ? AURORA_API_VULKAN : AURORA_API_NONE, first->extent.width, first->extent.height, (uint32_t)first->format);
    if (first && !first->ok) shm->error = AURORA_ERR_VK_USAGE;
    if (aurora_visible(shm) && first && first->ok) {
      // solo la primera swapchain (los juegos muestran una); su semáforo sustituye a los del juego
      VkSemaphore sem = drawOverlay(first, queue, info->pImageIndices[0], info, shm);
      if (sem) {
        VkPresentInfoKHR copy = *info;
        copy.waitSemaphoreCount = 1;
        copy.pWaitSemaphores = &sem;
        return d->QueuePresentKHR(queue, &copy);
      }
    }
  }
  return d->QueuePresentKHR(queue, info);
}

VKAPI_ATTR VkResult VKAPI_CALL CreateSwapchainKHR(VkDevice device, const VkSwapchainCreateInfoKHR* pCreateInfo,
                                                  const VkAllocationCallbacks* pAllocator, VkSwapchainKHR* pSwapchain) {
  DevData* d = devOf(dkey(device));
  if (!d) return VK_ERROR_INITIALIZATION_FAILED;
  VkSwapchainCreateInfoKHR ci = *pCreateInfo;
  bool ok = false;
  InstData* in = d->inst;
  if (!in->GetSurfaceCapabilities)
    in->GetSurfaceCapabilities = (PFN_vkGetPhysicalDeviceSurfaceCapabilitiesKHR)in->gipa(in->instance, "vkGetPhysicalDeviceSurfaceCapabilitiesKHR");
  if (in->GetSurfaceCapabilities && in->GetFormatProperties) {
    VkSurfaceCapabilitiesKHR caps = {};
    VkFormatProperties fp = {};
    in->GetFormatProperties(d->phys, ci.imageFormat, &fp);
    if (in->GetSurfaceCapabilities(d->phys, ci.surface, &caps) == VK_SUCCESS &&
        (caps.supportedUsageFlags & VK_IMAGE_USAGE_TRANSFER_DST_BIT) &&
        (fp.optimalTilingFeatures & VK_FORMAT_FEATURE_BLIT_DST_BIT)) {
      ci.imageUsage |= VK_IMAGE_USAGE_TRANSFER_DST_BIT;
      ok = true;
    }
  }
  VkResult r = d->CreateSwapchainKHR(device, &ci, pAllocator, pSwapchain);
  if (r != VK_SUCCESS && ok) {
    // por si el driver no lo acepta: la swapchain tal cual la pidió el juego
    ok = false;
    r = d->CreateSwapchainKHR(device, pCreateInfo, pAllocator, pSwapchain);
  }
  if (r != VK_SUCCESS) return r;

  SwapData* s = new SwapData();
  s->dev = d;
  s->swapchain = *pSwapchain;
  s->format = ci.imageFormat;
  s->extent = ci.imageExtent;
  s->ok = ok;
  uint32_t n = 0;
  d->GetSwapchainImagesKHR(device, *pSwapchain, &n, nullptr);
  s->images.resize(n);
  if (n) d->GetSwapchainImagesKHR(device, *pSwapchain, &n, s->images.data());
  std::lock_guard<std::mutex> l(g_lock);
  g_swap[*pSwapchain] = s;
  return r;
}

VKAPI_ATTR void VKAPI_CALL DestroySwapchainKHR(VkDevice device, VkSwapchainKHR swapchain, const VkAllocationCallbacks* pAllocator) {
  DevData* d = devOf(dkey(device));
  if (!d) return;
  SwapData* s = nullptr;
  {
    std::lock_guard<std::mutex> l(g_lock);
    auto it = g_swap.find(swapchain);
    if (it != g_swap.end()) { s = it->second; g_swap.erase(it); }
  }
  if (s) { destroySwap(s); delete s; }
  d->DestroySwapchainKHR(device, swapchain, pAllocator);
}

VKAPI_ATTR void VKAPI_CALL GetDeviceQueue(VkDevice device, uint32_t family, uint32_t index, VkQueue* pQueue) {
  DevData* d = devOf(dkey(device));
  if (!d) return;
  d->GetDeviceQueue(device, family, index, pQueue);
  if (pQueue && *pQueue) { std::lock_guard<std::mutex> l(g_lock); d->queueFamily[*pQueue] = family; }
}

VKAPI_ATTR void VKAPI_CALL GetDeviceQueue2(VkDevice device, const VkDeviceQueueInfo2* pInfo, VkQueue* pQueue) {
  DevData* d = devOf(dkey(device));
  if (!d || !d->GetDeviceQueue2) return;
  d->GetDeviceQueue2(device, pInfo, pQueue);
  if (pQueue && *pQueue) { std::lock_guard<std::mutex> l(g_lock); d->queueFamily[*pQueue] = pInfo->queueFamilyIndex; }
}

VKAPI_ATTR void VKAPI_CALL DestroyDevice(VkDevice device, const VkAllocationCallbacks* pAllocator) {
  void* k = dkey(device);
  DevData* d = devOf(k);
  if (!d) return;
  std::vector<SwapData*> mine;
  {
    std::lock_guard<std::mutex> l(g_lock);
    for (auto it = g_swap.begin(); it != g_swap.end();) {
      if (it->second->dev == d) { mine.push_back(it->second); it = g_swap.erase(it); }
      else ++it;
    }
    g_dev.erase(k);
  }
  for (SwapData* s : mine) { destroySwap(s); delete s; }
  for (auto& p : d->pools) d->DestroyCommandPool(device, p.second, nullptr);
  PFN_vkDestroyDevice destroy = d->DestroyDevice;
  delete d;
  destroy(device, pAllocator);
}

VKAPI_ATTR VkResult VKAPI_CALL CreateDevice(VkPhysicalDevice phys, const VkDeviceCreateInfo* pCreateInfo,
                                            const VkAllocationCallbacks* pAllocator, VkDevice* pDevice) {
  VkLayerDeviceCreateInfo* link = (VkLayerDeviceCreateInfo*)pCreateInfo->pNext;
  while (link && !(link->sType == VK_STRUCTURE_TYPE_LOADER_DEVICE_CREATE_INFO && link->function == VK_LAYER_LINK_INFO))
    link = (VkLayerDeviceCreateInfo*)link->pNext;
  VkLayerDeviceCreateInfo* cb = (VkLayerDeviceCreateInfo*)pCreateInfo->pNext;
  while (cb && !(cb->sType == VK_STRUCTURE_TYPE_LOADER_DEVICE_CREATE_INFO && cb->function == VK_LOADER_DATA_CALLBACK))
    cb = (VkLayerDeviceCreateInfo*)cb->pNext;
  if (!link) return VK_ERROR_INITIALIZATION_FAILED;

  PFN_vkGetInstanceProcAddr gipa = link->u.pLayerInfo->pfnNextGetInstanceProcAddr;
  PFN_vkGetDeviceProcAddr gdpa = link->u.pLayerInfo->pfnNextGetDeviceProcAddr;
  link->u.pLayerInfo = link->u.pLayerInfo->pNext;

  InstData* in = instOf(dkey(phys));
  if (!in) return VK_ERROR_INITIALIZATION_FAILED;
  PFN_vkCreateDevice create = (PFN_vkCreateDevice)gipa(in->instance, "vkCreateDevice");
  if (!create) return VK_ERROR_INITIALIZATION_FAILED;
  VkResult r = create(phys, pCreateInfo, pAllocator, pDevice);
  if (r != VK_SUCCESS) return r;

  DevData* d = new DevData();
  d->device = *pDevice;
  d->phys = phys;
  d->inst = in;
  d->gdpa = gdpa;
  d->setLoaderData = cb ? cb->u.pfnSetDeviceLoaderData : nullptr;
#define LOAD(n) d->n = (PFN_vk##n)gdpa(*pDevice, "vk" #n);
  DEV_FUNCS(LOAD)
#undef LOAD
  in->GetMemoryProperties(phys, &d->mem);
  uint32_t n = 0;
  in->GetQueueFamilyProperties(phys, &n, nullptr);
  d->families.resize(n);
  if (n) in->GetQueueFamilyProperties(phys, &n, d->families.data());
  std::lock_guard<std::mutex> l(g_lock);
  g_dev[dkey(*pDevice)] = d;
  return VK_SUCCESS;
}

VKAPI_ATTR VkResult VKAPI_CALL CreateInstance(const VkInstanceCreateInfo* pCreateInfo, const VkAllocationCallbacks* pAllocator,
                                              VkInstance* pInstance) {
  VkLayerInstanceCreateInfo* link = (VkLayerInstanceCreateInfo*)pCreateInfo->pNext;
  while (link && !(link->sType == VK_STRUCTURE_TYPE_LOADER_INSTANCE_CREATE_INFO && link->function == VK_LAYER_LINK_INFO))
    link = (VkLayerInstanceCreateInfo*)link->pNext;
  if (!link) return VK_ERROR_INITIALIZATION_FAILED;
  PFN_vkGetInstanceProcAddr gipa = link->u.pLayerInfo->pfnNextGetInstanceProcAddr;
  link->u.pLayerInfo = link->u.pLayerInfo->pNext;
  PFN_vkCreateInstance create = (PFN_vkCreateInstance)gipa(VK_NULL_HANDLE, "vkCreateInstance");
  if (!create) return VK_ERROR_INITIALIZATION_FAILED;
  VkResult r = create(pCreateInfo, pAllocator, pInstance);
  if (r != VK_SUCCESS) return r;

  InstData* in = new InstData();
  in->instance = *pInstance;
  in->gipa = gipa;
  in->DestroyInstance = (PFN_vkDestroyInstance)gipa(*pInstance, "vkDestroyInstance");
  in->GetMemoryProperties = (PFN_vkGetPhysicalDeviceMemoryProperties)gipa(*pInstance, "vkGetPhysicalDeviceMemoryProperties");
  in->GetFormatProperties = (PFN_vkGetPhysicalDeviceFormatProperties)gipa(*pInstance, "vkGetPhysicalDeviceFormatProperties");
  in->GetQueueFamilyProperties = (PFN_vkGetPhysicalDeviceQueueFamilyProperties)gipa(*pInstance, "vkGetPhysicalDeviceQueueFamilyProperties");
  in->GetSurfaceCapabilities = (PFN_vkGetPhysicalDeviceSurfaceCapabilitiesKHR)gipa(*pInstance, "vkGetPhysicalDeviceSurfaceCapabilitiesKHR");
  {
    std::lock_guard<std::mutex> l(g_lock);
    g_inst[dkey(*pInstance)] = in;
  }
#ifdef _WIN32
  // mientras la barra está abierta el juego no recibe el mando
  MH_STATUS st = MH_Initialize();
  if (st == MH_OK || st == MH_ERROR_ALREADY_INITIALIZED) aurora_input_block_start();
#endif
  return VK_SUCCESS;
}

VKAPI_ATTR void VKAPI_CALL DestroyInstance(VkInstance instance, const VkAllocationCallbacks* pAllocator) {
  void* k = dkey(instance);
  InstData* in = nullptr;
  {
    std::lock_guard<std::mutex> l(g_lock);
    auto it = g_inst.find(k);
    if (it != g_inst.end()) { in = it->second; g_inst.erase(it); }
  }
  if (!in) return;
  PFN_vkDestroyInstance destroy = in->DestroyInstance;
  delete in;
  destroy(instance, pAllocator);
}

PFN_vkVoidFunction deviceHook(const char* name);
PFN_vkVoidFunction instanceHook(const char* name);

} // namespace

AURORA_EXPORT VKAPI_ATTR PFN_vkVoidFunction VKAPI_CALL AuroraVk_GetDeviceProcAddr(VkDevice device, const char* name) {
  if (PFN_vkVoidFunction f = deviceHook(name)) {
    // vkGetDeviceQueue2 solo si el dispositivo la tiene
    if (strcmp(name, "vkGetDeviceQueue2") == 0) {
      DevData* d = devOf(dkey(device));
      if (!d || !d->GetDeviceQueue2) return d ? d->gdpa(device, name) : nullptr;
    }
    return f;
  }
  DevData* d = devOf(dkey(device));
  return d ? d->gdpa(device, name) : nullptr;
}

AURORA_EXPORT VKAPI_ATTR PFN_vkVoidFunction VKAPI_CALL AuroraVk_GetInstanceProcAddr(VkInstance instance, const char* name) {
  if (PFN_vkVoidFunction f = instanceHook(name)) return f;
  if (PFN_vkVoidFunction f = deviceHook(name)) return f;
  if (!instance) return nullptr;
  InstData* in = instOf(dkey(instance));
  return in ? in->gipa(instance, name) : nullptr;
}

// (con otro nombre: vk_layer.h ya declara vkNegotiateLoaderLayerInterfaceVersion sin
// exportar; el manifiesto de la capa le dice al cargador cómo se llama aquí)
AURORA_EXPORT VKAPI_ATTR VkResult VKAPI_CALL AuroraVk_NegotiateLoaderLayerInterfaceVersion(VkNegotiateLayerInterface* p) {
  if (!p || p->sType != LAYER_NEGOTIATE_INTERFACE_STRUCT) return VK_ERROR_INITIALIZATION_FAILED;
  if (p->loaderLayerInterfaceVersion >= 2) {
    p->pfnGetInstanceProcAddr = AuroraVk_GetInstanceProcAddr;
    p->pfnGetDeviceProcAddr = AuroraVk_GetDeviceProcAddr;
    p->pfnGetPhysicalDeviceProcAddr = nullptr;
  }
  if (p->loaderLayerInterfaceVersion > 2) p->loaderLayerInterfaceVersion = 2;
  return VK_SUCCESS;
}

namespace {
PFN_vkVoidFunction deviceHook(const char* name) {
#define H(n) if (strcmp(name, "vk" #n) == 0) return (PFN_vkVoidFunction)&n;
  H(QueuePresentKHR) H(CreateSwapchainKHR) H(DestroySwapchainKHR) H(GetDeviceQueue) H(GetDeviceQueue2) H(DestroyDevice)
#undef H
  if (strcmp(name, "vkGetDeviceProcAddr") == 0) return (PFN_vkVoidFunction)&AuroraVk_GetDeviceProcAddr;
  return nullptr;
}
PFN_vkVoidFunction instanceHook(const char* name) {
#define H(n) if (strcmp(name, "vk" #n) == 0) return (PFN_vkVoidFunction)&n;
  H(CreateInstance) H(DestroyInstance) H(CreateDevice)
#undef H
  if (strcmp(name, "vkGetInstanceProcAddr") == 0) return (PFN_vkVoidFunction)&AuroraVk_GetInstanceProcAddr;
  return nullptr;
}
} // namespace

#ifdef _WIN32
BOOL WINAPI DllMain(HINSTANCE inst, DWORD reason, LPVOID) {
  if (reason == DLL_PROCESS_ATTACH) DisableThreadLibraryCalls(inst);
  return TRUE;
}
#endif
