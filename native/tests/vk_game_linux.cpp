// Prueba de la capa de Vulkan en Linux (X11 + cualquier driver, p. ej. lavapipe).
//
// Hace de Aurora (pone una barra roja de 120x300 en la memoria compartida) y de
// juego: pinta todo de azul con un render pass, recrea la swapchain a mitad (como
// al cambiar la resolución) y al final lee una imagen presentada para comprobar
// que la franja izquierda es roja. Cuenta los mensajes de la capa de validación.
//
//   g++ -std=c++17 vk_game_linux.cpp -lvulkan -lX11 -o vk_game
//   VK_ADD_LAYER_PATH=<carpeta con el json> \
//   VK_INSTANCE_LAYERS=VK_LAYER_AURORA_overlay:VK_LAYER_KHRONOS_validation ./vk_game
#define VK_USE_PLATFORM_XLIB_KHR
#include <vulkan/vulkan.h>
#include <X11/Xlib.h>

#include "../overlay/shared.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <vector>

#define CHECK(x) do { VkResult r_ = (x); if (r_ != VK_SUCCESS) { printf("FALLO %s = %d (línea %d)\n", #x, r_, __LINE__); exit(10); } } while (0)

static int g_validation = 0;
static VKAPI_ATTR VkBool32 VKAPI_CALL onMessage(VkDebugUtilsMessageSeverityFlagBitsEXT sev, VkDebugUtilsMessageTypeFlagsEXT,
                                                 const VkDebugUtilsMessengerCallbackDataEXT* d, void*) {
  if (sev >= VK_DEBUG_UTILS_MESSAGE_SEVERITY_WARNING_BIT_EXT) {
    g_validation++;
    printf("VALIDACIÓN: %s\n", d->pMessage);
  }
  return VK_FALSE;
}

static AuroraShm* makeShm() {
  shm_unlink(AURORA_POSIX_SHM);
  int fd = shm_open(AURORA_POSIX_SHM, O_RDWR | O_CREAT, 0600);
  if (fd < 0 || ftruncate(fd, AURORA_SHM_SIZE) != 0) return nullptr;
  AuroraShm* s = (AuroraShm*)mmap(nullptr, AURORA_SHM_SIZE, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  if (s == MAP_FAILED) return nullptr;
  s->magic = AURORA_SHM_MAGIC;
  s->version = AURORA_SHM_VERSION;
  const uint32_t w = 120, h = 300;
  s->seq = 1;
  s->width = w; s->height = h; s->stride = w * 4;
  uint8_t* px = aurora_pixels(s);
  for (uint32_t i = 0; i < w * h; i++) { px[i * 4] = 0; px[i * 4 + 1] = 0; px[i * 4 + 2] = 255; px[i * 4 + 3] = 255; }
  s->seq = 2;
  s->auroraTick = GetTickCount();
  s->visible = 1;
  return s;
}

struct Swap {
  VkSwapchainKHR sc = VK_NULL_HANDLE;
  VkFormat format;
  VkExtent2D extent;
  std::vector<VkImage> images;
  std::vector<VkImageView> views;
  std::vector<VkFramebuffer> fbs;
  VkRenderPass rp = VK_NULL_HANDLE;
};

int main() {
  AuroraShm* shm = makeShm();
  if (!shm) { printf("no se pudo crear la memoria compartida\n"); return 2; }

  Display* dpy = XOpenDisplay(nullptr);
  if (!dpy) { printf("sin X11\n"); return 2; }
  Window xw = XCreateSimpleWindow(dpy, DefaultRootWindow(dpy), 0, 0, 640, 480, 0, 0, 0);
  XMapWindow(dpy, xw);
  XFlush(dpy);

  const char* iexts[] = { VK_KHR_SURFACE_EXTENSION_NAME, VK_KHR_XLIB_SURFACE_EXTENSION_NAME, VK_EXT_DEBUG_UTILS_EXTENSION_NAME };
  VkApplicationInfo app = { VK_STRUCTURE_TYPE_APPLICATION_INFO };
  app.apiVersion = VK_API_VERSION_1_1;
  VkInstanceCreateInfo ici = { VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO };
  ici.pApplicationInfo = &app;
  ici.enabledExtensionCount = 3;
  ici.ppEnabledExtensionNames = iexts;
  VkInstance inst;
  CHECK(vkCreateInstance(&ici, nullptr, &inst));
  auto createMessenger = (PFN_vkCreateDebugUtilsMessengerEXT)vkGetInstanceProcAddr(inst, "vkCreateDebugUtilsMessengerEXT");
  auto destroyMessenger = (PFN_vkDestroyDebugUtilsMessengerEXT)vkGetInstanceProcAddr(inst, "vkDestroyDebugUtilsMessengerEXT");
  VkDebugUtilsMessengerEXT messenger = VK_NULL_HANDLE;
  if (createMessenger) {
    VkDebugUtilsMessengerCreateInfoEXT mi = { VK_STRUCTURE_TYPE_DEBUG_UTILS_MESSENGER_CREATE_INFO_EXT };
    mi.messageSeverity = VK_DEBUG_UTILS_MESSAGE_SEVERITY_WARNING_BIT_EXT | VK_DEBUG_UTILS_MESSAGE_SEVERITY_ERROR_BIT_EXT;
    mi.messageType = VK_DEBUG_UTILS_MESSAGE_TYPE_GENERAL_BIT_EXT | VK_DEBUG_UTILS_MESSAGE_TYPE_VALIDATION_BIT_EXT |
                     VK_DEBUG_UTILS_MESSAGE_TYPE_PERFORMANCE_BIT_EXT;
    mi.pfnUserCallback = onMessage;
    createMessenger(inst, &mi, nullptr, &messenger);
  }

  VkXlibSurfaceCreateInfoKHR si = { VK_STRUCTURE_TYPE_XLIB_SURFACE_CREATE_INFO_KHR };
  si.dpy = dpy;
  si.window = xw;
  VkSurfaceKHR surface;
  CHECK(vkCreateXlibSurfaceKHR(inst, &si, nullptr, &surface));

  uint32_t n = 0;
  vkEnumeratePhysicalDevices(inst, &n, nullptr);
  std::vector<VkPhysicalDevice> pds(n);
  vkEnumeratePhysicalDevices(inst, &n, pds.data());
  VkPhysicalDevice pd = pds[0];
  vkGetPhysicalDeviceQueueFamilyProperties(pd, &n, nullptr);
  std::vector<VkQueueFamilyProperties> qf(n);
  vkGetPhysicalDeviceQueueFamilyProperties(pd, &n, qf.data());
  uint32_t family = 0;
  for (uint32_t i = 0; i < n; i++) {
    VkBool32 present = VK_FALSE;
    vkGetPhysicalDeviceSurfaceSupportKHR(pd, i, surface, &present);
    if ((qf[i].queueFlags & VK_QUEUE_GRAPHICS_BIT) && present) { family = i; break; }
  }
  float prio = 1;
  VkDeviceQueueCreateInfo qi = { VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO };
  qi.queueFamilyIndex = family;
  qi.queueCount = 1;
  qi.pQueuePriorities = &prio;
  const char* dexts[] = { VK_KHR_SWAPCHAIN_EXTENSION_NAME };
  VkDeviceCreateInfo dci = { VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO };
  dci.queueCreateInfoCount = 1;
  dci.pQueueCreateInfos = &qi;
  dci.enabledExtensionCount = 1;
  dci.ppEnabledExtensionNames = dexts;
  VkDevice dev;
  CHECK(vkCreateDevice(pd, &dci, nullptr, &dev));
  VkQueue queue;
  vkGetDeviceQueue(dev, family, 0, &queue);

  VkCommandPoolCreateInfo pci = { VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO };
  pci.flags = VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT;
  pci.queueFamilyIndex = family;
  VkCommandPool pool;
  CHECK(vkCreateCommandPool(dev, &pci, nullptr, &pool));
  VkCommandBufferAllocateInfo cai = { VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO };
  cai.commandPool = pool;
  cai.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY;
  cai.commandBufferCount = 1;
  VkCommandBuffer cmd;
  CHECK(vkAllocateCommandBuffers(dev, &cai, &cmd));
  VkSemaphoreCreateInfo sci = { VK_STRUCTURE_TYPE_SEMAPHORE_CREATE_INFO };
  VkSemaphore acquired, rendered;
  CHECK(vkCreateSemaphore(dev, &sci, nullptr, &acquired));
  CHECK(vkCreateSemaphore(dev, &sci, nullptr, &rendered));
  VkFenceCreateInfo fci = { VK_STRUCTURE_TYPE_FENCE_CREATE_INFO };
  VkFence fence;
  CHECK(vkCreateFence(dev, &fci, nullptr, &fence));

  auto makeSwap = [&](Swap& s, VkSwapchainKHR old) {
    VkSurfaceCapabilitiesKHR caps;
    vkGetPhysicalDeviceSurfaceCapabilitiesKHR(pd, surface, &caps);
    uint32_t fc = 0;
    vkGetPhysicalDeviceSurfaceFormatsKHR(pd, surface, &fc, nullptr);
    std::vector<VkSurfaceFormatKHR> fmts(fc);
    vkGetPhysicalDeviceSurfaceFormatsKHR(pd, surface, &fc, fmts.data());
    s.format = fmts[0].format;
    for (auto& f : fmts) if (f.format == VK_FORMAT_B8G8R8A8_UNORM) s.format = f.format;
    s.extent = caps.currentExtent.width != 0xFFFFFFFFu ? caps.currentExtent : VkExtent2D{ 640, 480 };
    VkSwapchainCreateInfoKHR ci = { VK_STRUCTURE_TYPE_SWAPCHAIN_CREATE_INFO_KHR };
    ci.surface = surface;
    ci.minImageCount = caps.minImageCount + 1;
    ci.imageFormat = s.format;
    ci.imageColorSpace = VK_COLOR_SPACE_SRGB_NONLINEAR_KHR;
    ci.imageExtent = s.extent;
    ci.imageArrayLayers = 1;
    // sin TRANSFER_DST: la capa lo tiene que añadir ella
    ci.imageUsage = VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT | VK_IMAGE_USAGE_TRANSFER_SRC_BIT;
    ci.imageSharingMode = VK_SHARING_MODE_EXCLUSIVE;
    ci.preTransform = caps.currentTransform;
    ci.compositeAlpha = VK_COMPOSITE_ALPHA_OPAQUE_BIT_KHR;
    ci.presentMode = VK_PRESENT_MODE_FIFO_KHR;
    ci.clipped = VK_TRUE;
    ci.oldSwapchain = old;
    CHECK(vkCreateSwapchainKHR(dev, &ci, nullptr, &s.sc));
    uint32_t ic = 0;
    vkGetSwapchainImagesKHR(dev, s.sc, &ic, nullptr);
    s.images.resize(ic);
    vkGetSwapchainImagesKHR(dev, s.sc, &ic, s.images.data());
    VkAttachmentDescription att = {};
    att.format = s.format;
    att.samples = VK_SAMPLE_COUNT_1_BIT;
    att.loadOp = VK_ATTACHMENT_LOAD_OP_CLEAR;
    att.storeOp = VK_ATTACHMENT_STORE_OP_STORE;
    att.stencilLoadOp = VK_ATTACHMENT_LOAD_OP_DONT_CARE;
    att.stencilStoreOp = VK_ATTACHMENT_STORE_OP_DONT_CARE;
    att.initialLayout = VK_IMAGE_LAYOUT_UNDEFINED;
    att.finalLayout = VK_IMAGE_LAYOUT_PRESENT_SRC_KHR;
    VkAttachmentReference ref = { 0, VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL };
    VkSubpassDescription sub = {};
    sub.pipelineBindPoint = VK_PIPELINE_BIND_POINT_GRAPHICS;
    sub.colorAttachmentCount = 1;
    sub.pColorAttachments = &ref;
    VkSubpassDependency dep = {};
    dep.srcSubpass = VK_SUBPASS_EXTERNAL;
    dep.dstSubpass = 0;
    dep.srcStageMask = VK_PIPELINE_STAGE_COLOR_ATTACHMENT_OUTPUT_BIT;
    dep.dstStageMask = VK_PIPELINE_STAGE_COLOR_ATTACHMENT_OUTPUT_BIT;
    dep.dstAccessMask = VK_ACCESS_COLOR_ATTACHMENT_WRITE_BIT;
    VkRenderPassCreateInfo rpi = { VK_STRUCTURE_TYPE_RENDER_PASS_CREATE_INFO };
    rpi.attachmentCount = 1;
    rpi.pAttachments = &att;
    rpi.subpassCount = 1;
    rpi.pSubpasses = &sub;
    rpi.dependencyCount = 1;
    rpi.pDependencies = &dep;
    CHECK(vkCreateRenderPass(dev, &rpi, nullptr, &s.rp));
    for (VkImage img : s.images) {
      VkImageViewCreateInfo vi = { VK_STRUCTURE_TYPE_IMAGE_VIEW_CREATE_INFO };
      vi.image = img;
      vi.viewType = VK_IMAGE_VIEW_TYPE_2D;
      vi.format = s.format;
      vi.subresourceRange = { VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, 0, 1 };
      VkImageView v;
      CHECK(vkCreateImageView(dev, &vi, nullptr, &v));
      s.views.push_back(v);
      VkFramebufferCreateInfo fi = { VK_STRUCTURE_TYPE_FRAMEBUFFER_CREATE_INFO };
      fi.renderPass = s.rp;
      fi.attachmentCount = 1;
      fi.pAttachments = &v;
      fi.width = s.extent.width;
      fi.height = s.extent.height;
      fi.layers = 1;
      VkFramebuffer fb;
      CHECK(vkCreateFramebuffer(dev, &fi, nullptr, &fb));
      s.fbs.push_back(fb);
    }
  };
  auto freeSwap = [&](Swap& s) {
    for (auto fb : s.fbs) vkDestroyFramebuffer(dev, fb, nullptr);
    for (auto v : s.views) vkDestroyImageView(dev, v, nullptr);
    vkDestroyRenderPass(dev, s.rp, nullptr);
    vkDestroySwapchainKHR(dev, s.sc, nullptr);
    s = Swap();
  };

  Swap sw;
  makeSwap(sw, VK_NULL_HANDLE);
  printf("swapchain %ux%u formato %d, %zu imágenes\n", sw.extent.width, sw.extent.height, sw.format, sw.images.size());

  for (int f = 0; f < 90; f++) {
    shm->auroraTick = GetTickCount();
    if (f == 45) {
      // como al cambiar la resolución: swapchain nueva a partir de la vieja
      vkDeviceWaitIdle(dev);
      Swap old = sw;
      Swap nw;
      makeSwap(nw, old.sc);
      freeSwap(old);
      sw = nw;
    }
    uint32_t idx;
    CHECK(vkAcquireNextImageKHR(dev, sw.sc, UINT64_MAX, acquired, VK_NULL_HANDLE, &idx));
    vkResetCommandBuffer(cmd, 0);
    VkCommandBufferBeginInfo bi = { VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO };
    vkBeginCommandBuffer(cmd, &bi);
    VkClearValue clear;
    clear.color = { { 0.0f, 0.0f, 1.0f, 1.0f } };
    VkRenderPassBeginInfo rbi = { VK_STRUCTURE_TYPE_RENDER_PASS_BEGIN_INFO };
    rbi.renderPass = sw.rp;
    rbi.framebuffer = sw.fbs[idx];
    rbi.renderArea.extent = sw.extent;
    rbi.clearValueCount = 1;
    rbi.pClearValues = &clear;
    vkCmdBeginRenderPass(cmd, &rbi, VK_SUBPASS_CONTENTS_INLINE);
    vkCmdEndRenderPass(cmd);
    vkEndCommandBuffer(cmd);
    VkPipelineStageFlags stage = VK_PIPELINE_STAGE_COLOR_ATTACHMENT_OUTPUT_BIT;
    VkSubmitInfo sub = { VK_STRUCTURE_TYPE_SUBMIT_INFO };
    sub.waitSemaphoreCount = 1;
    sub.pWaitSemaphores = &acquired;
    sub.pWaitDstStageMask = &stage;
    sub.commandBufferCount = 1;
    sub.pCommandBuffers = &cmd;
    sub.signalSemaphoreCount = 1;
    sub.pSignalSemaphores = &rendered;
    CHECK(vkQueueSubmit(queue, 1, &sub, fence));
    VkPresentInfoKHR pi = { VK_STRUCTURE_TYPE_PRESENT_INFO_KHR };
    pi.waitSemaphoreCount = 1;
    pi.pWaitSemaphores = &rendered;
    pi.swapchainCount = 1;
    pi.pSwapchains = &sw.sc;
    pi.pImageIndices = &idx;
    CHECK(vkQueuePresentKHR(queue, &pi));
    vkWaitForFences(dev, 1, &fence, VK_TRUE, UINT64_MAX);
    vkResetFences(dev, 1, &fence);
  }
  vkDeviceWaitIdle(dev);
  printf("capa: api=%u error=%u dibujado=%u imagen=%ux%u formato=%u\n", shm->api, shm->error, shm->drawnSeq, shm->backWidth,
         shm->backHeight, shm->format);

  // leer una imagen ya presentada (todas llevaban la barra)
  uint32_t idx;
  CHECK(vkAcquireNextImageKHR(dev, sw.sc, UINT64_MAX, acquired, VK_NULL_HANDLE, &idx));
  VkBufferCreateInfo bci = { VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO };
  bci.size = (VkDeviceSize)sw.extent.width * sw.extent.height * 4;
  bci.usage = VK_BUFFER_USAGE_TRANSFER_DST_BIT;
  VkBuffer buf;
  CHECK(vkCreateBuffer(dev, &bci, nullptr, &buf));
  VkMemoryRequirements mr;
  vkGetBufferMemoryRequirements(dev, buf, &mr);
  VkPhysicalDeviceMemoryProperties mp;
  vkGetPhysicalDeviceMemoryProperties(pd, &mp);
  uint32_t mt = 0;
  for (uint32_t i = 0; i < mp.memoryTypeCount; i++)
    if ((mr.memoryTypeBits & (1u << i)) && (mp.memoryTypes[i].propertyFlags & (VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT)) ==
                                               (VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT)) { mt = i; break; }
  VkMemoryAllocateInfo mai = { VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO };
  mai.allocationSize = mr.size;
  mai.memoryTypeIndex = mt;
  VkDeviceMemory mem;
  CHECK(vkAllocateMemory(dev, &mai, nullptr, &mem));
  vkBindBufferMemory(dev, buf, mem, 0);
  vkResetCommandBuffer(cmd, 0);
  VkCommandBufferBeginInfo bi = { VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO };
  vkBeginCommandBuffer(cmd, &bi);
  VkImageMemoryBarrier b = { VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER };
  b.oldLayout = VK_IMAGE_LAYOUT_PRESENT_SRC_KHR;
  b.newLayout = VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL;
  b.dstAccessMask = VK_ACCESS_TRANSFER_READ_BIT;
  b.srcQueueFamilyIndex = b.dstQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
  b.image = sw.images[idx];
  b.subresourceRange = { VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, 0, 1 };
  vkCmdPipelineBarrier(cmd, VK_PIPELINE_STAGE_TRANSFER_BIT, VK_PIPELINE_STAGE_TRANSFER_BIT, 0, 0, nullptr, 0, nullptr, 1, &b);
  VkBufferImageCopy c = {};
  c.imageSubresource = { VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1 };
  c.imageExtent = { sw.extent.width, sw.extent.height, 1 };
  vkCmdCopyImageToBuffer(cmd, sw.images[idx], VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL, buf, 1, &c);
  vkEndCommandBuffer(cmd);
  VkPipelineStageFlags stage = VK_PIPELINE_STAGE_TRANSFER_BIT;
  VkSubmitInfo sub = { VK_STRUCTURE_TYPE_SUBMIT_INFO };
  sub.waitSemaphoreCount = 1;
  sub.pWaitSemaphores = &acquired;
  sub.pWaitDstStageMask = &stage;
  sub.commandBufferCount = 1;
  sub.pCommandBuffers = &cmd;
  CHECK(vkQueueSubmit(queue, 1, &sub, fence));
  vkWaitForFences(dev, 1, &fence, VK_TRUE, UINT64_MAX);
  uint8_t* px;
  vkMapMemory(dev, mem, 0, VK_WHOLE_SIZE, 0, (void**)&px);
  auto at = [&](uint32_t x, uint32_t y) { return px + ((size_t)y * sw.extent.width + x) * 4; };
  bool bgra = sw.format == VK_FORMAT_B8G8R8A8_UNORM || sw.format == VK_FORMAT_B8G8R8A8_SRGB;
  auto red = [&](uint8_t* p) { return bgra ? p[2] : p[0]; };
  auto blue = [&](uint8_t* p) { return bgra ? p[0] : p[2]; };
  uint32_t y = sw.extent.height / 2;
  printf("píxeles (R,B): (10)=%d,%d (150)=%d,%d (500)=%d,%d\n", red(at(10, y)), blue(at(10, y)), red(at(150, y)), blue(at(150, y)),
         red(at(500, y)), blue(at(500, y)));
  bool ok = red(at(10, y)) > 200 && blue(at(10, y)) < 60 && red(at(150, y)) > 200 && blue(at(500, y)) > 200 && red(at(500, y)) < 60;
  vkUnmapMemory(dev, mem);

  vkDestroyBuffer(dev, buf, nullptr);
  vkFreeMemory(dev, mem, nullptr);
  freeSwap(sw);
  vkDestroyFence(dev, fence, nullptr);
  vkDestroySemaphore(dev, acquired, nullptr);
  vkDestroySemaphore(dev, rendered, nullptr);
  vkDestroyCommandPool(dev, pool, nullptr);
  vkDestroyDevice(dev, nullptr);
  vkDestroySurfaceKHR(inst, surface, nullptr);
  if (messenger) destroyMessenger(inst, messenger, nullptr);
  vkDestroyInstance(inst, nullptr);
  printf("mensajes de validación: %d\n", g_validation);
  printf(ok ? "OK: la barra se dibuja dentro del juego Vulkan\n" : "FALLO: no se ve la barra\n");
  shm_unlink(AURORA_POSIX_SHM);
  return ok && g_validation == 0 ? 0 : 3;
}
