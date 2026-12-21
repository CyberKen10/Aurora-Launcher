// Partes comunes de la DLL de la barra dentro del juego (aurora_overlay64/32.dll).
//
// La DLL engancha la función con la que el juego muestra cada imagen:
//   - DirectX 10/11/12: IDXGISwapChain::Present / Present1   (dxgi_hook.cpp, d3d12_render.cpp)
//   - DirectX 9:        IDirect3DDevice9::Present / PresentEx  (d3d9_hook.cpp)
//   - OpenGL:           SwapBuffers / wglSwapBuffers          (gl_hook.cpp)
// y, cuando la barra está abierta, dibuja encima el último fotograma que dejó Aurora.
#pragma once

#include "shared.h"
#include "MinHook.h"

extern HMODULE g_module;
extern DWORD g_tlsDepth;

// Evita dibujar dos veces en la misma imagen cuando una función enganchada llama
// por dentro a otra (Present → Present1, SwapBuffers → wglSwapBuffers, DirectX 9
// sobre DirectX 12…). Solo dibuja la llamada de fuera.
struct AuroraReentry {
  bool outer;
  AuroraReentry() {
    uintptr_t d = (uintptr_t)TlsGetValue(g_tlsDepth);
    outer = d == 0;
    TlsSetValue(g_tlsDepth, (void*)(d + 1));
  }
  ~AuroraReentry() {
    uintptr_t d = (uintptr_t)TlsGetValue(g_tlsDepth);
    TlsSetValue(g_tlsDepth, (void*)(d ? d - 1 : 0));
  }
};

template <class T> inline void aurora_release(T*& p) {
  if (p) { p->Release(); p = nullptr; }
}

// Engancha target. Vale también si ya estaba enganchado (dos API que comparten función).
inline bool aurora_hook(void* target, void* detour, void** orig) {
  if (!target) return false;
  MH_STATUS st = MH_CreateHook(target, detour, orig);
  if (st == MH_ERROR_ALREADY_CREATED) return true;
  if (st != MH_OK) return false;
  return MH_EnableHook(target) == MH_OK;
}

// Ventana oculta para crear los dispositivos de prueba (nunca se muestra).
HWND aurora_probe_window();
void aurora_probe_window_destroy(HWND hwnd);

// Solo se dibuja en imágenes de tamaño de juego (no en ventanitas de lanzadores, vídeos…)
inline bool aurora_target_ok(uint32_t w, uint32_t h) { return w >= 320 && h >= 200; }

// Ancho de la barra en una imagen de bw x bh: todo el alto, pegada a la izquierda.
inline float aurora_panel_width(uint32_t bw, uint32_t bh, uint32_t fw, uint32_t fh) {
  float pw = (float)fw * ((float)bh / (float)fh);
  return pw > (float)bw ? (float)bw : pw;
}

// Apunta por qué no se puede dibujar, salvo que otra API del juego ya esté dibujando.
inline void aurora_error(AuroraShm* s, uint32_t err) {
  if (!s) return;
  DWORD self = GetCurrentProcessId();
  bool drawing = s->gamePid == self && s->api != AURORA_API_NONE && (uint32_t)(GetTickCount() - s->presentTick) < 1500u;
  if (drawing) return;
  s->gamePid = self;
  s->error = err;
}

// Sombreador de DirectX 10/11/12: rect = esquinas en coordenadas de pantalla (-1..1),
// opts.x = 1 si la imagen del juego es lineal (sRGB o coma flotante).
extern const char kAuroraShader[];
extern const size_t kAuroraShaderLen;

// Cada API: instala sus enganches si el juego ya ha cargado su DLL.
// Devuelve true cuando ya no hace falta volver a intentarlo.
bool aurora_dxgi_install(AuroraShm* s);
bool aurora_d3d12_install(AuroraShm* s, void** present, void** present1); // ExecuteCommandLists + Present de DX12
bool aurora_d3d9_install(AuroraShm* s);
bool aurora_gl_install(AuroraShm* s);

// DirectX 12: dibuja en la swapchain. Devuelve false si la swapchain no es de DirectX 12.
bool aurora_d3d12_draw(void* swapchain, AuroraShm* s);
