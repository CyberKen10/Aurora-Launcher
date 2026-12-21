#include "input_block.h"
#include "shared.h"
#include "MinHook.h"
#include <xinput.h>

namespace {

typedef DWORD(WINAPI* GetStateFn)(DWORD, XINPUT_STATE*);

const wchar_t* const kDlls[] = { L"xinput1_4.dll", L"xinput1_3.dll", L"xinput9_1_0.dll", L"xinput1_2.dll", L"xinput1_1.dll" };
const int kDllCount = 5;

// [dll][0] = XInputGetState, [dll][1] = ordinal 100 (XInputGetStateEx, incluye el botón Guía)
GetStateFn g_orig[kDllCount][2] = {};
bool g_done[kDllCount][2] = {};

inline bool blocked() {
  AuroraShm* s = aurora_shm();
  return aurora_visible(s) && s->blockInput;
}

template <int D, int F>
DWORD WINAPI hook(DWORD user, XINPUT_STATE* st) {
  DWORD r = g_orig[D][F](user, st);
  if (r == ERROR_SUCCESS && st && blocked()) {
    // mando "suelto": nada pulsado. Se cambia el número de paquete para que el
    // juego note el cambio (y otra vez al cerrar la barra).
    st->dwPacketNumber ^= 0x80000000u;
    ZeroMemory(&st->Gamepad, sizeof(st->Gamepad));
  }
  return r;
}

template <int D>
void hookDll() {
  HMODULE m = GetModuleHandleW(kDlls[D]);
  if (!m) return;
  void* targets[2] = { (void*)GetProcAddress(m, "XInputGetState"), (void*)GetProcAddress(m, MAKEINTRESOURCEA(100)) };
  void* detours[2] = { (void*)&hook<D, 0>, (void*)&hook<D, 1> };
  for (int f = 0; f < 2; f++) {
    if (g_done[D][f] || !targets[f]) continue;
    g_done[D][f] = true;
    if (MH_CreateHook(targets[f], detours[f], (void**)&g_orig[D][f]) == MH_OK) MH_EnableHook(targets[f]);
  }
}

DWORD WINAPI watch(void*) {
  // los juegos pueden cargar XInput más tarde (al conectar un mando, al pasar del menú…)
  for (;;) {
    hookDll<0>(); hookDll<1>(); hookDll<2>(); hookDll<3>(); hookDll<4>();
    Sleep(2000);
  }
}

} // namespace

void aurora_input_block_start(void) {
  static LONG started = 0;
  if (InterlockedExchange(&started, 1)) return;
  HANDLE t = CreateThread(NULL, 0, watch, NULL, 0, NULL);
  if (t) CloseHandle(t);
}
