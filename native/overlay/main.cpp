// DLL de la barra dentro del juego: arranque.
//
// Aurora carga esta DLL en el juego (solo en los juegos en los que lo activas y
// nunca en juegos con antitrampas). Un hilo espera a que el juego cargue DirectX u
// OpenGL y engancha la función con la que muestra cada imagen. Cuando la barra está
// cerrada no se dibuja nada; el juego no pierde el foco ni sale de pantalla completa.

#include "overlay.h"
#include "input_block.h"

HMODULE g_module = nullptr;
DWORD g_tlsDepth = TLS_OUT_OF_INDEXES;

namespace {

const wchar_t kProbeClass[] = L"AuroraOverlayProbe";
LONG g_classReady = 0;

DWORD WINAPI init(void*) {
  MH_STATUS st = MH_Initialize();
  if (st != MH_OK && st != MH_ERROR_ALREADY_INITIALIZED) return 0;
  // el mando se puede bloquear aunque no se pueda dibujar dentro
  aurora_input_block_start();

  bool dxgi = false, d3d9 = false, gl = false, reported = false;
  const DWORD start = GetTickCount();
  for (;;) {
    AuroraShm* s = aurora_shm();
    // el juego puede cargar DirectX u OpenGL un poco después de abrir su ventana
    if (!dxgi && (GetModuleHandleW(L"dxgi.dll") || GetModuleHandleW(L"d3d11.dll") || GetModuleHandleW(L"d3d12.dll")))
      dxgi = aurora_dxgi_install(s);
    if (!d3d9 && GetModuleHandleW(L"d3d9.dll")) d3d9 = aurora_d3d9_install(s);
    if (!gl && GetModuleHandleW(L"opengl32.dll")) gl = aurora_gl_install(s);
    if (dxgi && d3d9 && gl) break;

    DWORD elapsed = GetTickCount() - start;
    if (!reported && elapsed > 20000 && s &&
        !(s->hooks & (AURORA_HOOK_DXGI | AURORA_HOOK_D3D9 | AURORA_HOOK_OPENGL))) {
      reported = true;
      aurora_error(s, AURORA_ERR_NO_API);
    }
    if (elapsed > 5 * 60000) break;
    Sleep(500);
  }
  return 0;
}

} // namespace

HWND aurora_probe_window() {
  if (!InterlockedExchange(&g_classReady, 1)) {
    WNDCLASSEXW wc = { sizeof(wc) };
    wc.lpfnWndProc = DefWindowProcW;
    wc.hInstance = g_module;
    wc.lpszClassName = kProbeClass;
    RegisterClassExW(&wc);
  }
  return CreateWindowExW(0, kProbeClass, L"", WS_OVERLAPPEDWINDOW, 0, 0, 64, 64, nullptr, nullptr, g_module, nullptr);
}

void aurora_probe_window_destroy(HWND hwnd) {
  if (hwnd) DestroyWindow(hwnd);
}

BOOL WINAPI DllMain(HINSTANCE inst, DWORD reason, LPVOID reserved) {
  if (reason == DLL_PROCESS_ATTACH) {
    DisableThreadLibraryCalls(inst);
    g_module = inst;
    g_tlsDepth = TlsAlloc();
    HANDLE t = CreateThread(nullptr, 0, init, nullptr, 0, nullptr);
    if (t) CloseHandle(t);
  } else if (reason == DLL_PROCESS_DETACH && !reserved) {
    // descarga explícita (no al cerrar el juego): quitar los enganches
    MH_DisableHook(MH_ALL_HOOKS);
    MH_Uninitialize();
  }
  return TRUE;
}
