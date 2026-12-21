// Memoria compartida entre Aurora Launcher y el juego.
//
// Aurora dibuja la barra rápida (sin ventana) y deja aquí cada fotograma en BGRA
// con alfa premultiplicado. La DLL de la barra (DirectX 9/11/12 y OpenGL) o la capa
// de Vulkan, ya dentro del juego, la copia encima de la imagen del juego justo
// antes de mostrarla.
// Si Aurora no está abierto, la memoria no existe y no se dibuja nada.
//
// La misma estructura está descrita en src/ingame.js: si cambias algo, cámbialo
// en los dos sitios y sube AURORA_SHM_VERSION.
#pragma once

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#else
#include "../tests/posix_shim.h" // solo para probar la capa de Vulkan en Linux
#endif
#include <stdint.h>
#include <string.h>

#define AURORA_SHM_NAME L"Local\\AuroraLauncherOverlay"
#define AURORA_SHM_MAGIC 0x4F525541u /* 'AURO' */
#define AURORA_SHM_VERSION 2u
#define AURORA_SHM_HEADER 4096u
#define AURORA_SHM_PIXELS (32u * 1024u * 1024u)
#define AURORA_SHM_SIZE (AURORA_SHM_HEADER + AURORA_SHM_PIXELS)

enum AuroraApi {
  AURORA_API_NONE = 0, AURORA_API_D3D11 = 1, AURORA_API_VULKAN = 2,
  AURORA_API_D3D12 = 3, AURORA_API_D3D9 = 4, AURORA_API_OPENGL = 5
};
enum AuroraError {
  AURORA_ERR_NONE = 0,
  AURORA_ERR_NO_API = 1,       // el juego no ha cargado DirectX ni OpenGL
  AURORA_ERR_UNSUPPORTED = 2,  // dibuja con una API que no se puede usar (DirectX 10, p. ej.)
  AURORA_ERR_DUMMY_DEVICE = 3, // no se pudo crear el dispositivo de prueba para enganchar Present
  AURORA_ERR_HOOK = 4,         // MinHook no pudo enganchar el dibujado
  AURORA_ERR_SHADER = 5,       // no se pudieron crear los recursos de dibujo
  AURORA_ERR_VK_USAGE = 6,     // la swapchain de Vulkan no permite copiar encima
  AURORA_ERR_D3D12_QUEUE = 7   // aún no se sabe en qué cola de DirectX 12 dibuja el juego
};

// Qué se ha enganchado dentro del juego (campo hooks; para el registro de Aurora)
enum AuroraHooks {
  AURORA_HOOK_DXGI = 1u << 0,       // Present de DXGI (DirectX 10/11/12)
  AURORA_HOOK_DXGI12 = 1u << 1,     // Present de una swapchain de DirectX 12 (si es otra función)
  AURORA_HOOK_D3D12_EXEC = 1u << 2, // ExecuteCommandLists (para saber la cola de DirectX 12)
  AURORA_HOOK_D3D9 = 1u << 3,
  AURORA_HOOK_OPENGL = 1u << 4,
  AURORA_HOOK_XINPUT = 1u << 5,
  AURORA_HOOK_DINPUT = 1u << 6,
  AURORA_HOOK_Q_SWAPCHAIN = 1u << 7, // cola de DirectX 12 sacada de la swapchain
  AURORA_HOOK_Q_EXEC = 1u << 8       // cola de DirectX 12 sacada de ExecuteCommandLists
};

#pragma pack(push, 4)
typedef struct AuroraShm {
  uint32_t magic;                // 0
  uint32_t version;              // 4
  volatile uint32_t visible;     // 8   Aurora: 1 = dibujar la barra
  volatile uint32_t blockInput;  // 12  Aurora: 1 = el juego no recibe el mando
  volatile uint32_t seq;         // 16  Aurora: contador; impar mientras escribe un fotograma
  volatile uint32_t width;       // 20  Aurora: tamaño del fotograma
  volatile uint32_t height;      // 24
  volatile uint32_t stride;      // 28  bytes por fila
  volatile uint32_t gamePid;     // 32  juego: proceso que dibuja
  volatile uint32_t api;         // 36  juego: AuroraApi
  volatile uint32_t presentTick; // 40  juego: GetTickCount() del último fotograma
  volatile uint32_t drawnSeq;    // 44  juego: último fotograma de la barra dibujado
  volatile uint32_t error;       // 48  juego: AuroraError
  volatile uint32_t backWidth;   // 52  juego: resolución de la imagen del juego
  volatile uint32_t backHeight;  // 56
  volatile uint32_t format;      // 60  juego: formato (DXGI_FORMAT o VkFormat)
  volatile uint32_t auroraTick;  // 64  Aurora: GetTickCount() mientras la barra está abierta
  volatile uint32_t inputTick;   // 68  juego: GetTickCount(); el bloqueo del mando está cargado
  volatile uint32_t hooks;       // 72  juego: AuroraHooks
} AuroraShm;
#pragma pack(pop)

// La barra se dibuja solo si Aurora sigue vivo: si se cierra o se cuelga con la
// barra abierta, a los 3 s el juego vuelve a la normalidad (y recupera el mando).
static inline int aurora_alive(AuroraShm* s) {
  return s && (uint32_t)(GetTickCount() - s->auroraTick) < 3000u;
}
static inline int aurora_visible(AuroraShm* s) { return s && s->visible && aurora_alive(s); }
// El juego no recibe el mando: con la barra dentro del juego y también con la barra
// normal (ventana encima) si la DLL está cargada pero no puede dibujar.
static inline int aurora_input_blocked(AuroraShm* s) { return s && s->blockInput && aurora_alive(s); }

static inline void aurora_add_hooks(AuroraShm* s, uint32_t bits) {
#ifdef _WIN32
  if (s) InterlockedOr((volatile LONG*)&s->hooks, (LONG)bits);
#else
  if (s) s->hooks |= bits;
#endif
}

static inline uint8_t* aurora_pixels(AuroraShm* s) { return (uint8_t*)s + AURORA_SHM_HEADER; }

// Abre la memoria que crea Aurora (no la crea: si Aurora no está, no hay barra).
// Se reintenta como mucho una vez por segundo.
static inline AuroraShm* aurora_shm(void) {
  static AuroraShm* view = NULL;
  static DWORD lastTry = 0;
  if (view) return view;
  DWORD now = GetTickCount();
  if (lastTry && now - lastTry < 1000) return NULL;
  lastTry = now;
  HANDLE h = OpenFileMappingW(FILE_MAP_READ | FILE_MAP_WRITE, FALSE, AURORA_SHM_NAME);
  if (!h) return NULL;
  AuroraShm* v = (AuroraShm*)MapViewOfFile(h, FILE_MAP_READ | FILE_MAP_WRITE, 0, 0, AURORA_SHM_SIZE);
  if (!v) { CloseHandle(h); return NULL; }
  if (v->magic != AURORA_SHM_MAGIC || v->version != AURORA_SHM_VERSION) {
    UnmapViewOfFile(v);
    CloseHandle(h);
    return NULL;
  }
  view = v; // el handle se queda abierto mientras viva el juego
  return view;
}

// Marca que el juego está dibujando (Aurora lo usa para saber si la barra puede ir dentro).
static inline void aurora_heartbeat(AuroraShm* s, uint32_t api, uint32_t w, uint32_t h, uint32_t fmt) {
  if (s->api != api && s->error) s->error = AURORA_ERR_NONE;
  s->gamePid = GetCurrentProcessId();
  s->api = api;
  s->backWidth = w;
  s->backHeight = h;
  s->format = fmt;
  s->presentTick = GetTickCount();
}

// Copia el fotograma de la barra si ha cambiado desde lastSeq. copyRow(dst, row, src, bytes)
// recibe cada fila. Devuelve 1 si se ha copiado un fotograma completo y coherente.
typedef void (*AuroraRowFn)(void* ctx, uint32_t row, const uint8_t* src, uint32_t bytes);
static inline int aurora_read_frame(AuroraShm* s, uint32_t* lastSeq, uint32_t* outW, uint32_t* outH,
                                    int (*prepare)(void* ctx, uint32_t w, uint32_t h), AuroraRowFn copyRow, void* ctx) {
  uint32_t s1 = s->seq;
  MemoryBarrier();
  if ((s1 & 1u) || s1 == *lastSeq) return 0;
  uint32_t w = s->width, h = s->height, stride = s->stride;
  if (!w || !h || stride < w * 4u || (uint64_t)stride * h > AURORA_SHM_PIXELS) return 0;
  if (!prepare(ctx, w, h)) return 0;
  const uint8_t* px = aurora_pixels(s);
  for (uint32_t y = 0; y < h; y++) copyRow(ctx, y, px + (size_t)y * stride, w * 4u);
  MemoryBarrier();
  if (s->seq != s1) return 0; // Aurora lo estaba cambiando: se usará el siguiente
  *lastSeq = s1;
  *outW = w;
  *outH = h;
  return 1;
}
