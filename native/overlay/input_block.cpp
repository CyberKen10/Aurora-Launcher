// Mientras la barra de Aurora está abierta, el juego no recibe el mando.
//
// Se enganchan XInput (todas sus versiones) y DirectInput 8 (mandos que no son de
// Xbox en juegos antiguos). Aurora sigue leyendo el mando por su cuenta para mover
// la barra. Vale tanto con la barra dentro del juego como con la barra normal (ventana
// encima del juego) cuando el juego tiene la DLL cargada.

#include "input_block.h"
#include "shared.h"
#include "MinHook.h"
#include <xinput.h>

#define DIRECTINPUT_VERSION 0x0800
#include <dinput.h>

namespace {

inline bool blocked() { return aurora_input_blocked(aurora_shm()) != 0; }

// ---------------- XInput ----------------

typedef DWORD(WINAPI* GetStateFn)(DWORD, XINPUT_STATE*);

const wchar_t* const kXInputDlls[] = { L"xinput1_4.dll", L"xinput1_3.dll", L"xinput9_1_0.dll", L"xinput1_2.dll", L"xinput1_1.dll" };
const int kXInputCount = 5;

// [dll][0] = XInputGetState, [dll][1] = ordinal 100 (XInputGetStateEx, incluye el botón Guía)
GetStateFn g_xOrig[kXInputCount][2] = {};
bool g_xDone[kXInputCount][2] = {};

template <int D, int F>
DWORD WINAPI xHook(DWORD user, XINPUT_STATE* st) {
  DWORD r = g_xOrig[D][F](user, st);
  if (r == ERROR_SUCCESS && st && blocked()) {
    // mando "suelto": nada pulsado. Se cambia el número de paquete para que el
    // juego note el cambio (y otra vez al cerrar la barra).
    st->dwPacketNumber ^= 0x80000000u;
    ZeroMemory(&st->Gamepad, sizeof(st->Gamepad));
  }
  return r;
}

template <int D>
bool hookXInput() {
  HMODULE m = GetModuleHandleW(kXInputDlls[D]);
  if (!m) return false;
  void* targets[2] = { (void*)GetProcAddress(m, "XInputGetState"), (void*)GetProcAddress(m, MAKEINTRESOURCEA(100)) };
  void* detours[2] = { (void*)&xHook<D, 0>, (void*)&xHook<D, 1> };
  bool any = false;
  for (int f = 0; f < 2; f++) {
    if (!targets[f]) continue;
    if (!g_xDone[D][f]) {
      g_xDone[D][f] = true;
      if (MH_CreateHook(targets[f], detours[f], (void**)&g_xOrig[D][f]) == MH_OK) MH_EnableHook(targets[f]);
    }
    any = any || g_xOrig[D][f];
  }
  return any;
}

// ---------------- DirectInput 8 ----------------

typedef HRESULT(WINAPI* DI8CreateFn)(HINSTANCE, DWORD, REFIID, LPVOID*, LPUNKNOWN);
typedef HRESULT(STDMETHODCALLTYPE* DevStateFn)(IUnknown*, DWORD, LPVOID);
typedef HRESULT(STDMETHODCALLTYPE* DevDataFn)(IUnknown*, DWORD, LPDIDEVICEOBJECTDATA, LPDWORD, DWORD);
typedef HRESULT(STDMETHODCALLTYPE* DevCapsFn)(IUnknown*, LPDIDEVCAPS);

// definidos aquí para no depender de dxguid.lib
const GUID kIID_DI8W = { 0xBF798031, 0x483A, 0x4DA2, { 0xAA, 0x99, 0x5D, 0x64, 0xED, 0x36, 0x97, 0x00 } };
const GUID kIID_DI8A = { 0xBF798030, 0x483A, 0x4DA2, { 0xAA, 0x99, 0x5D, 0x64, 0xED, 0x36, 0x97, 0x00 } };
const GUID kGUID_SysKeyboard = { 0x6F1D2B61, 0xD5A0, 0x11CF, { 0xBF, 0xC7, 0x44, 0x45, 0x53, 0x54, 0x00, 0x00 } };

// [0] = interfaz W, [1] = interfaz A
DevStateFn g_diState[2] = {};
DevDataFn g_diData[2] = {};
bool g_diDone = false;

// Por dispositivo: si es un mando y su último estado sin bloquear (para devolverlo "quieto")
struct DevInfo {
  void* dev;
  int pad; // -1 = sin saber, 0 = no, 1 = sí
  DWORD size;
  uint8_t last[sizeof(DIJOYSTATE2)];
};
DevInfo g_devs[16] = {};
unsigned g_devNext = 0;
SRWLOCK g_devLock = SRWLOCK_INIT;

DevInfo* devInfo(IUnknown* dev) {
  AcquireSRWLockExclusive(&g_devLock);
  DevInfo* found = nullptr;
  for (auto& d : g_devs)
    if (d.dev == dev) { found = &d; break; }
  if (!found) {
    found = &g_devs[g_devNext++ % 16];
    found->dev = dev;
    found->pad = -1;
    found->size = 0;
  }
  ReleaseSRWLockExclusive(&g_devLock);
  if (found->pad < 0) {
    DIDEVCAPS caps = {};
    caps.dwSize = sizeof(caps);
    DevCapsFn getCaps = (DevCapsFn)(*(void***)dev)[3];
    if (SUCCEEDED(getCaps(dev, &caps))) {
      BYTE t = (BYTE)(caps.dwDevType & 0xFF);
      found->pad = (t == DI8DEVTYPE_JOYSTICK || t == DI8DEVTYPE_GAMEPAD || t == DI8DEVTYPE_DRIVING ||
                    t == DI8DEVTYPE_FLIGHT || t == DI8DEVTYPE_1STPERSON) ? 1 : 0;
    } else {
      found->pad = 0;
    }
  }
  return found;
}

template <int N>
HRESULT STDMETHODCALLTYPE diState(IUnknown* dev, DWORD size, LPVOID data) {
  HRESULT r = g_diState[N](dev, size, data);
  if (FAILED(r) || !data || !size) return r;
  DevInfo* d = devInfo(dev);
  if (d->pad != 1) return r;
  if (!blocked()) {
    if (size <= sizeof(d->last)) { memcpy(d->last, data, size); d->size = size; }
    return r;
  }
  // mando quieto: ejes donde estaban, crucetas sueltas y ningún botón
  bool joy = size == sizeof(DIJOYSTATE) || size == sizeof(DIJOYSTATE2);
  if (d->size == size) memcpy(data, d->last, size);
  else if (joy) memset(data, 0, size);
  else return r;
  if (joy) {
    DIJOYSTATE* js = (DIJOYSTATE*)data;
    for (auto& pov : js->rgdwPOV) pov = 0xFFFFFFFFu;
    if (size == sizeof(DIJOYSTATE2)) memset(((DIJOYSTATE2*)data)->rgbButtons, 0, sizeof(((DIJOYSTATE2*)data)->rgbButtons));
    else memset(js->rgbButtons, 0, sizeof(js->rgbButtons));
  }
  return r;
}

template <int N>
HRESULT STDMETHODCALLTYPE diData(IUnknown* dev, DWORD size, LPDIDEVICEOBJECTDATA data, LPDWORD inOut, DWORD flags) {
  HRESULT r = g_diData[N](dev, size, data, inOut, flags);
  // los eventos del mando se tiran mientras la barra está abierta
  if (SUCCEEDED(r) && data && inOut && blocked() && devInfo(dev)->pad == 1) *inOut = 0;
  return r;
}

bool hookDirectInput() {
  if (g_diDone) return g_diState[0] || g_diState[1];
  HMODULE m = GetModuleHandleW(L"dinput8.dll");
  if (!m) return false;
  g_diDone = true;
  DI8CreateFn create = (DI8CreateFn)GetProcAddress(m, "DirectInput8Create");
  if (!create) return false;
  const GUID* iids[2] = { &kIID_DI8W, &kIID_DI8A };
  void* stateHooks[2] = { (void*)&diState<0>, (void*)&diState<1> };
  void* dataHooks[2] = { (void*)&diData<0>, (void*)&diData<1> };
  for (int i = 0; i < 2; i++) {
    IDirectInput8W* di = nullptr;
    if (FAILED(create(GetModuleHandleW(nullptr), DIRECTINPUT_VERSION, *iids[i], (void**)&di, nullptr)) || !di) continue;
    IDirectInputDevice8W* dev = nullptr;
    if (SUCCEEDED(di->CreateDevice(kGUID_SysKeyboard, &dev, nullptr)) && dev) {
      void** vt = *(void***)dev;
      // 9 = GetDeviceState, 10 = GetDeviceData (en las dos interfaces, A y W)
      if (MH_CreateHook(vt[9], stateHooks[i], (void**)&g_diState[i]) == MH_OK) MH_EnableHook(vt[9]);
      if (MH_CreateHook(vt[10], dataHooks[i], (void**)&g_diData[i]) == MH_OK) MH_EnableHook(vt[10]);
      dev->Release();
    }
    di->Release();
  }
  return g_diState[0] || g_diState[1];
}

DWORD WINAPI watch(void*) {
  MH_STATUS st = MH_Initialize();
  if (st != MH_OK && st != MH_ERROR_ALREADY_INITIALIZED) return 0;
  // los juegos pueden cargar XInput o DirectInput más tarde (al conectar un mando…)
  for (unsigned i = 0;; i++) {
    AuroraShm* s = aurora_shm();
    if (i % 4 == 0) {
      bool x = false;
      x |= hookXInput<0>();
      x |= hookXInput<1>();
      x |= hookXInput<2>();
      x |= hookXInput<3>();
      x |= hookXInput<4>();
      bool d = hookDirectInput();
      if (s) aurora_add_hooks(s, (x ? (uint32_t)AURORA_HOOK_XINPUT : 0u) | (d ? (uint32_t)AURORA_HOOK_DINPUT : 0u));
    }
    // señal de vida: Aurora sabe que en este juego se puede bloquear el mando
    if (s) s->inputTick = GetTickCount();
    Sleep(500);
  }
}

} // namespace

void aurora_input_block_start(void) {
  static LONG started = 0;
  if (InterlockedExchange(&started, 1)) return;
  HANDLE t = CreateThread(NULL, 0, watch, NULL, 0, NULL);
  if (t) CloseHandle(t);
}
