// Barra dentro del juego: DirectX 9.
//
// Engancha IDirect3DDevice9::Present (y PresentEx, y el Present de las swapchains
// adicionales) y dibuja la barra con la tubería fija (sin sombreadores), guardando
// y restaurando todo el estado del juego con un state block. Reset y ResetEx también
// se enganchan para soltar antes nuestra textura (si no, Reset fallaría).

#include "overlay.h"

#include <d3d9.h>

namespace {

typedef IDirect3D9*(WINAPI* Create9Fn)(UINT);
typedef HRESULT(WINAPI* Create9ExFn)(UINT, IDirect3D9Ex**);
typedef HRESULT(STDMETHODCALLTYPE* PresentFn)(IDirect3DDevice9*, const RECT*, const RECT*, HWND, const RGNDATA*);
typedef HRESULT(STDMETHODCALLTYPE* PresentExFn)(IDirect3DDevice9Ex*, const RECT*, const RECT*, HWND, const RGNDATA*, DWORD);
typedef HRESULT(STDMETHODCALLTYPE* SwapPresentFn)(IDirect3DSwapChain9*, const RECT*, const RECT*, HWND, const RGNDATA*, DWORD);
typedef HRESULT(STDMETHODCALLTYPE* ResetFn)(IDirect3DDevice9*, D3DPRESENT_PARAMETERS*);
typedef HRESULT(STDMETHODCALLTYPE* ResetExFn)(IDirect3DDevice9Ex*, D3DPRESENT_PARAMETERS*, D3DDISPLAYMODEEX*);

// [0] = funciones del dispositivo Ex de prueba, [1] = las del dispositivo normal si son otras
PresentFn g_oPresent[2] = {};
PresentExFn g_oPresentEx = nullptr;
SwapPresentFn g_oSwapPresent[2] = {};
ResetFn g_oReset[2] = {};
ResetExFn g_oResetEx = nullptr;

struct Vertex { float x, y, z, rhw, u, v; };
const DWORD kFvf = D3DFVF_XYZRHW | D3DFVF_TEX1;

struct Renderer {
  IDirect3DDevice9* dev = nullptr; // sin AddRef: solo para saber si cambia el dispositivo
  IDirect3DTexture9* sys = nullptr; // en memoria del sistema (se escribe aquí)
  IDirect3DTexture9* vid = nullptr; // en la tarjeta (D3DPOOL_DEFAULT: se suelta en Reset)
  UINT texW = 0, texH = 0;          // tamaño de la textura (potencia de 2 si la tarjeta lo pide)
  uint32_t frameW = 0, frameH = 0;
  uint32_t lastSeq = 0xFFFFFFFFu;
  bool hasFrame = false;
  bool dirty = false; // hay que copiar sys → vid
  bool pow2 = false;
  DWORD maxW = 4096, maxH = 4096;

  void releaseDefault() {
    aurora_release(vid);
    dirty = hasFrame; // tras Reset se vuelve a subir el último fotograma
  }
  void releaseAll() {
    aurora_release(vid);
    aurora_release(sys);
    texW = texH = frameW = frameH = 0;
    lastSeq = 0xFFFFFFFFu;
    hasFrame = dirty = false;
  }
} R;

UINT nextPow2(UINT v) {
  UINT p = 1;
  while (p < v) p <<= 1;
  return p;
}

struct LockCtx {
  D3DLOCKED_RECT lr;
  bool locked;
};

int prepareTexture(void* p, uint32_t w, uint32_t h) {
  LockCtx* c = (LockCtx*)p;
  UINT tw = R.pow2 ? nextPow2(w) : w, th = R.pow2 ? nextPow2(h) : h;
  if (tw > R.maxW || th > R.maxH) return 0;
  if (!R.sys || R.texW != tw || R.texH != th) {
    aurora_release(R.vid);
    aurora_release(R.sys);
    if (FAILED(R.dev->CreateTexture(tw, th, 1, 0, D3DFMT_A8R8G8B8, D3DPOOL_SYSTEMMEM, &R.sys, nullptr))) return 0;
    R.texW = tw;
    R.texH = th;
    R.hasFrame = false;
    // lo que sobra de la textura (potencia de 2) queda transparente
    D3DLOCKED_RECT lr;
    if (SUCCEEDED(R.sys->LockRect(0, &lr, nullptr, 0))) {
      for (UINT y = 0; y < th; y++) memset((uint8_t*)lr.pBits + (size_t)y * lr.Pitch, 0, (size_t)tw * 4);
      R.sys->UnlockRect(0);
    }
  }
  if (FAILED(R.sys->LockRect(0, &c->lr, nullptr, 0))) return 0;
  c->locked = true;
  return 1;
}

void copyRow(void* p, uint32_t row, const uint8_t* src, uint32_t bytes) {
  LockCtx* c = (LockCtx*)p;
  memcpy((uint8_t*)c->lr.pBits + (size_t)row * c->lr.Pitch, src, bytes);
}

// Dibuja la barra en target (la imagen que se va a mostrar) o, si es null, en el búfer 0.
void draw(IDirect3DDevice9* dev, IDirect3DSurface9* target) {
  AuroraShm* s = aurora_shm();
  if (!s || !dev) return;

  IDirect3DSurface9* bb = target;
  if (bb) bb->AddRef();
  else if (FAILED(dev->GetBackBuffer(0, 0, D3DBACKBUFFER_TYPE_MONO, &bb)) || !bb) return;
  D3DSURFACE_DESC bd;
  if (FAILED(bb->GetDesc(&bd)) || !aurora_target_ok(bd.Width, bd.Height)) { bb->Release(); return; }
  aurora_heartbeat(s, AURORA_API_D3D9, bd.Width, bd.Height, (uint32_t)bd.Format);
  if (!aurora_visible(s) || dev->TestCooperativeLevel() != D3D_OK) { bb->Release(); return; }

  if (dev != R.dev) {
    R.releaseAll();
    R.dev = dev;
    D3DCAPS9 caps;
    if (SUCCEEDED(dev->GetDeviceCaps(&caps))) {
      R.pow2 = (caps.TextureCaps & D3DPTEXTURECAPS_POW2) && !(caps.TextureCaps & D3DPTEXTURECAPS_NONPOW2CONDITIONAL);
      R.maxW = caps.MaxTextureWidth;
      R.maxH = caps.MaxTextureHeight;
    }
  }

  LockCtx lc = {};
  uint32_t w = 0, h = 0;
  int got = aurora_read_frame(s, &R.lastSeq, &w, &h, prepareTexture, copyRow, &lc);
  if (lc.locked) R.sys->UnlockRect(0);
  if (got) { R.hasFrame = true; R.dirty = true; R.frameW = w; R.frameH = h; }
  if (!R.hasFrame) { bb->Release(); return; }

  if (!R.vid && FAILED(dev->CreateTexture(R.texW, R.texH, 1, 0, D3DFMT_A8R8G8B8, D3DPOOL_DEFAULT, &R.vid, nullptr))) {
    s->error = AURORA_ERR_SHADER;
    bb->Release();
    return;
  }
  if (R.dirty && SUCCEEDED(dev->UpdateTexture(R.sys, R.vid))) R.dirty = false;

  // guardar el estado del juego
  IDirect3DStateBlock9* sb = nullptr;
  if (FAILED(dev->CreateStateBlock(D3DSBT_ALL, &sb)) || !sb) { bb->Release(); return; }
  IDirect3DSurface9* oldRt[4] = {};
  for (DWORD i = 0; i < 4; i++) dev->GetRenderTarget(i, &oldRt[i]);
  IDirect3DSurface9* oldDs = nullptr;
  dev->GetDepthStencilSurface(&oldDs);

  dev->SetRenderTarget(0, bb);
  for (DWORD i = 1; i < 4; i++)
    if (oldRt[i]) dev->SetRenderTarget(i, nullptr);
  dev->SetDepthStencilSurface(nullptr);
  D3DVIEWPORT9 vp = { 0, 0, bd.Width, bd.Height, 0.0f, 1.0f };
  dev->SetViewport(&vp);

  dev->SetPixelShader(nullptr);
  dev->SetVertexShader(nullptr);
  dev->SetFVF(kFvf);
  dev->SetTexture(0, R.vid);
  for (DWORD i = 1; i < 8; i++) dev->SetTexture(i, nullptr);
  dev->SetRenderState(D3DRS_FILLMODE, D3DFILL_SOLID);
  dev->SetRenderState(D3DRS_SHADEMODE, D3DSHADE_GOURAUD);
  dev->SetRenderState(D3DRS_ZENABLE, FALSE);
  dev->SetRenderState(D3DRS_ZWRITEENABLE, FALSE);
  dev->SetRenderState(D3DRS_ALPHATESTENABLE, FALSE);
  dev->SetRenderState(D3DRS_CULLMODE, D3DCULL_NONE);
  dev->SetRenderState(D3DRS_LIGHTING, FALSE);
  dev->SetRenderState(D3DRS_FOGENABLE, FALSE);
  dev->SetRenderState(D3DRS_STENCILENABLE, FALSE);
  dev->SetRenderState(D3DRS_SCISSORTESTENABLE, FALSE);
  dev->SetRenderState(D3DRS_CLIPPLANEENABLE, 0);
  dev->SetRenderState(D3DRS_SRGBWRITEENABLE, FALSE);
  dev->SetRenderState(D3DRS_COLORWRITEENABLE, 0xF);
  dev->SetRenderState(D3DRS_ALPHABLENDENABLE, TRUE); // alfa premultiplicado
  dev->SetRenderState(D3DRS_SEPARATEALPHABLENDENABLE, FALSE);
  dev->SetRenderState(D3DRS_BLENDOP, D3DBLENDOP_ADD);
  dev->SetRenderState(D3DRS_SRCBLEND, D3DBLEND_ONE);
  dev->SetRenderState(D3DRS_DESTBLEND, D3DBLEND_INVSRCALPHA);
  dev->SetTextureStageState(0, D3DTSS_COLOROP, D3DTOP_SELECTARG1);
  dev->SetTextureStageState(0, D3DTSS_COLORARG1, D3DTA_TEXTURE);
  dev->SetTextureStageState(0, D3DTSS_ALPHAOP, D3DTOP_SELECTARG1);
  dev->SetTextureStageState(0, D3DTSS_ALPHAARG1, D3DTA_TEXTURE);
  dev->SetTextureStageState(0, D3DTSS_TEXCOORDINDEX, 0);
  dev->SetTextureStageState(0, D3DTSS_TEXTURETRANSFORMFLAGS, D3DTTFF_DISABLE);
  dev->SetTextureStageState(1, D3DTSS_COLOROP, D3DTOP_DISABLE);
  dev->SetTextureStageState(1, D3DTSS_ALPHAOP, D3DTOP_DISABLE);
  dev->SetSamplerState(0, D3DSAMP_MINFILTER, D3DTEXF_LINEAR);
  dev->SetSamplerState(0, D3DSAMP_MAGFILTER, D3DTEXF_LINEAR);
  dev->SetSamplerState(0, D3DSAMP_MIPFILTER, D3DTEXF_NONE);
  dev->SetSamplerState(0, D3DSAMP_ADDRESSU, D3DTADDRESS_CLAMP);
  dev->SetSamplerState(0, D3DSAMP_ADDRESSV, D3DTADDRESS_CLAMP);
  dev->SetSamplerState(0, D3DSAMP_SRGBTEXTURE, FALSE);

  float pw = aurora_panel_width(bd.Width, bd.Height, R.frameW, R.frameH);
  float u1 = (float)R.frameW / (float)R.texW, v1 = (float)R.frameH / (float)R.texH;
  float x1 = pw - 0.5f, y1 = (float)bd.Height - 0.5f;
  Vertex quad[4] = {
    { -0.5f, -0.5f, 0.0f, 1.0f, 0.0f, 0.0f },
    { x1, -0.5f, 0.0f, 1.0f, u1, 0.0f },
    { -0.5f, y1, 0.0f, 1.0f, 0.0f, v1 },
    { x1, y1, 0.0f, 1.0f, u1, v1 },
  };
  if (SUCCEEDED(dev->BeginScene())) {
    dev->DrawPrimitiveUP(D3DPT_TRIANGLESTRIP, 2, quad, sizeof(Vertex));
    dev->EndScene();
    s->drawnSeq = R.lastSeq;
    s->error = AURORA_ERR_NONE;
  }

  // devolver el estado del juego
  for (DWORD i = 0; i < 4; i++) {
    if (i == 0 || oldRt[i]) dev->SetRenderTarget(i, oldRt[i]);
    aurora_release(oldRt[i]);
  }
  dev->SetDepthStencilSurface(oldDs);
  aurora_release(oldDs);
  sb->Apply();
  sb->Release();
  bb->Release();
}

template <int N>
HRESULT STDMETHODCALLTYPE hkPresent(IDirect3DDevice9* d, const RECT* a, const RECT* b, HWND w, const RGNDATA* r) {
  AuroraReentry g;
  if (g.outer) draw(d, nullptr);
  return g_oPresent[N](d, a, b, w, r);
}

HRESULT STDMETHODCALLTYPE hkPresentEx(IDirect3DDevice9Ex* d, const RECT* a, const RECT* b, HWND w, const RGNDATA* r, DWORD f) {
  AuroraReentry g;
  if (g.outer) draw(d, nullptr);
  return g_oPresentEx(d, a, b, w, r, f);
}

template <int N>
HRESULT STDMETHODCALLTYPE hkSwapPresent(IDirect3DSwapChain9* sc, const RECT* a, const RECT* b, HWND w, const RGNDATA* r, DWORD f) {
  AuroraReentry g;
  if (g.outer) {
    IDirect3DDevice9* d = nullptr;
    IDirect3DSurface9* bb = nullptr;
    if (SUCCEEDED(sc->GetDevice(&d)) && d && SUCCEEDED(sc->GetBackBuffer(0, D3DBACKBUFFER_TYPE_MONO, &bb)) && bb) draw(d, bb);
    aurora_release(bb);
    aurora_release(d);
  }
  return g_oSwapPresent[N](sc, a, b, w, r, f);
}

template <int N>
HRESULT STDMETHODCALLTYPE hkReset(IDirect3DDevice9* d, D3DPRESENT_PARAMETERS* pp) {
  if (d == R.dev) R.releaseDefault();
  return g_oReset[N](d, pp);
}

HRESULT STDMETHODCALLTYPE hkResetEx(IDirect3DDevice9Ex* d, D3DPRESENT_PARAMETERS* pp, D3DDISPLAYMODEEX* mode) {
  if (d == R.dev) R.releaseDefault();
  return g_oResetEx(d, pp, mode);
}

// dispositivo de prueba: primero de verdad (HAL) y si no, uno vacío (NULLREF)
template <class D3D, class DEV>
DEV* probeDevice(D3D* d3d, HWND hwnd, bool ex) {
  D3DPRESENT_PARAMETERS pp = {};
  pp.Windowed = TRUE;
  pp.SwapEffect = D3DSWAPEFFECT_DISCARD;
  pp.BackBufferFormat = D3DFMT_UNKNOWN;
  pp.BackBufferWidth = 64;
  pp.BackBufferHeight = 64;
  pp.hDeviceWindow = hwnd;
  const D3DDEVTYPE types[] = { D3DDEVTYPE_HAL, D3DDEVTYPE_NULLREF };
  for (D3DDEVTYPE t : types) {
    DEV* dev = nullptr;
    HRESULT hr;
    const DWORD flags = D3DCREATE_SOFTWARE_VERTEXPROCESSING | D3DCREATE_DISABLE_DRIVER_MANAGEMENT | D3DCREATE_FPU_PRESERVE;
    if (ex) hr = ((IDirect3D9Ex*)d3d)->CreateDeviceEx(D3DADAPTER_DEFAULT, t, hwnd, flags, &pp, nullptr, (IDirect3DDevice9Ex**)&dev);
    else hr = d3d->CreateDevice(D3DADAPTER_DEFAULT, t, hwnd, flags, &pp, (IDirect3DDevice9**)&dev);
    if (SUCCEEDED(hr) && dev) return dev;
  }
  return nullptr;
}

void* swapPresentOf(IDirect3DDevice9* dev) {
  IDirect3DSwapChain9* sc = nullptr;
  void* fn = nullptr;
  if (SUCCEEDED(dev->GetSwapChain(0, &sc)) && sc) {
    fn = (*(void***)sc)[3];
    sc->Release();
  }
  return fn;
}

} // namespace

bool aurora_d3d9_install(AuroraShm* s) {
  HMODULE m = GetModuleHandleW(L"d3d9.dll");
  if (!m) return false;
  Create9Fn create = (Create9Fn)GetProcAddress(m, "Direct3DCreate9");
  Create9ExFn createEx = (Create9ExFn)GetProcAddress(m, "Direct3DCreate9Ex");
  if (!create) return true;
  HWND hwnd = aurora_probe_window();
  if (!hwnd) return false;

  // funciones del dispositivo Ex (sirven para los dos tipos) …
  void* fnEx[6] = {}; // Present, Reset, swapchain Present, PresentEx, ResetEx
  IDirect3D9Ex* d3dEx = nullptr;
  if (createEx && SUCCEEDED(createEx(D3D_SDK_VERSION, &d3dEx)) && d3dEx) {
    if (IDirect3DDevice9Ex* dev = probeDevice<IDirect3D9Ex, IDirect3DDevice9Ex>(d3dEx, hwnd, true)) {
      void** vt = *(void***)dev;
      fnEx[0] = vt[17];
      fnEx[1] = vt[16];
      fnEx[2] = swapPresentOf(dev);
      fnEx[3] = vt[121];
      fnEx[4] = vt[132];
      dev->Release();
    }
    d3dEx->Release();
  }
  // … y del dispositivo normal, por si fueran otras
  void* fn[3] = {};
  if (IDirect3D9* d3d = create(D3D_SDK_VERSION)) {
    if (IDirect3DDevice9* dev = probeDevice<IDirect3D9, IDirect3DDevice9>(d3d, hwnd, false)) {
      void** vt = *(void***)dev;
      fn[0] = vt[17];
      fn[1] = vt[16];
      fn[2] = swapPresentOf(dev);
      dev->Release();
    }
    d3d->Release();
  }
  aurora_probe_window_destroy(hwnd);

  if (!fnEx[0] && !fn[0]) {
    aurora_error(s, AURORA_ERR_DUMMY_DEVICE);
    return true; // no se insiste: crear dispositivos en bucle podría molestar al juego
  }
  bool ok = false;
  if (fnEx[0]) {
    ok |= aurora_hook(fnEx[0], (void*)&hkPresent<0>, (void**)&g_oPresent[0]);
    aurora_hook(fnEx[1], (void*)&hkReset<0>, (void**)&g_oReset[0]);
    aurora_hook(fnEx[2], (void*)&hkSwapPresent<0>, (void**)&g_oSwapPresent[0]);
    aurora_hook(fnEx[3], (void*)&hkPresentEx, (void**)&g_oPresentEx);
    aurora_hook(fnEx[4], (void*)&hkResetEx, (void**)&g_oResetEx);
  }
  if (fn[0] && fn[0] != fnEx[0]) ok |= aurora_hook(fn[0], (void*)&hkPresent<1>, (void**)&g_oPresent[1]);
  if (fn[1] && fn[1] != fnEx[1]) aurora_hook(fn[1], (void*)&hkReset<1>, (void**)&g_oReset[1]);
  if (fn[2] && fn[2] != fnEx[2]) aurora_hook(fn[2], (void*)&hkSwapPresent<1>, (void**)&g_oSwapPresent[1]);
  if (ok) aurora_add_hooks(s, AURORA_HOOK_D3D9);
  else aurora_error(s, AURORA_ERR_HOOK);
  return true;
}
