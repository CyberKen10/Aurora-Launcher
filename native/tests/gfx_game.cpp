// Prueba: "juego" que pinta todo de azul durante unos segundos con la API que se
// le diga y, al final, lee su propia imagen. Con la barra de Aurora dentro, la franja
// izquierda sale roja (la barra de prueba de fake_aurora es roja y opaca).
//   gfx_game.exe d3d11-flip | d3d11-bitblt | d3d12 | d3d9 | d3d9ex | gl
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <d3d11.h>
#include <d3d12.h>
#include <dxgi1_4.h>
#include <d3d9.h>
#include <GL/gl.h>
#include <stdio.h>
#include <string.h>

static const int W = 640, H = 480, FRAMES = 400; // ~12 s

typedef void (*PixelFn)(void* ctx, int x, int y, int rgb[3]);

// (10,240) y (150,240) dentro de la barra (192 px de ancho a 480 de alto); (500,240) fuera
static int check(PixelFn px, void* ctx) {
  int a[3], b[3], c[3];
  px(ctx, 10, 240, a);
  px(ctx, 150, 240, b);
  px(ctx, 500, 240, c);
  printf("pixeles: (10,240)=%d,%d,%d (150,240)=%d,%d,%d (500,240)=%d,%d,%d\n", a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  bool red = a[0] > 200 && a[2] < 60 && b[0] > 200 && b[2] < 60;
  bool blueOutside = c[2] > 200 && c[0] < 60;
  printf(red && blueOutside ? "OK: la barra se dibuja dentro del juego\n" : "FALLO: no se ve la barra\n");
  return red && blueOutside ? 0 : 3;
}

static HWND makeWindow() {
  WNDCLASSW wc = {};
  wc.lpfnWndProc = DefWindowProcW;
  wc.hInstance = GetModuleHandleW(nullptr);
  wc.lpszClassName = L"AuroraTestGame";
  wc.style = CS_OWNDC;
  RegisterClassW(&wc);
  RECT r = { 0, 0, W, H };
  AdjustWindowRect(&r, WS_OVERLAPPEDWINDOW, FALSE);
  return CreateWindowW(L"AuroraTestGame", L"juego de prueba", WS_OVERLAPPEDWINDOW | WS_VISIBLE, 0, 0, r.right - r.left,
                       r.bottom - r.top, nullptr, nullptr, wc.hInstance, nullptr);
}

static void pump() {
  MSG m;
  while (PeekMessageW(&m, nullptr, 0, 0, PM_REMOVE)) DispatchMessageW(&m);
}

static void ready(const char* what) {
  printf("juego listo (pid %lu, %s)\n", GetCurrentProcessId(), what);
  fflush(stdout);
}

// ---------------- DirectX 11 ----------------
struct Map { unsigned char* p; int pitch; int r, g, b; };
static void mapPixel(void* c, int x, int y, int rgb[3]) {
  Map* m = (Map*)c;
  unsigned char* q = m->p + y * m->pitch + x * 4;
  rgb[0] = q[m->r]; rgb[1] = q[m->g]; rgb[2] = q[m->b];
}

static int runD3D11(HWND hw, bool flip) {
  DXGI_SWAP_CHAIN_DESC sd = {};
  sd.BufferCount = flip ? 2 : 1;
  sd.BufferDesc.Width = W;
  sd.BufferDesc.Height = H;
  sd.BufferDesc.Format = DXGI_FORMAT_R8G8B8A8_UNORM;
  sd.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT;
  sd.OutputWindow = hw;
  sd.SampleDesc.Count = 1;
  sd.Windowed = TRUE;
  sd.SwapEffect = flip ? DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL : DXGI_SWAP_EFFECT_SEQUENTIAL;
  IDXGISwapChain* sc = nullptr;
  ID3D11Device* dev = nullptr;
  ID3D11DeviceContext* ctx = nullptr;
  HRESULT hr = D3D11CreateDeviceAndSwapChain(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, 0, nullptr, 0, D3D11_SDK_VERSION, &sd, &sc, &dev, nullptr, &ctx);
  if (FAILED(hr)) hr = D3D11CreateDeviceAndSwapChain(nullptr, D3D_DRIVER_TYPE_WARP, nullptr, 0, nullptr, 0, D3D11_SDK_VERSION, &sd, &sc, &dev, nullptr, &ctx);
  if (FAILED(hr)) { printf("no se pudo crear DirectX 11: %08lx\n", (unsigned long)hr); return 1; }
  ready(flip ? "DirectX 11 flip" : "DirectX 11 bitblt");

  ID3D11Texture2D* bb = nullptr;
  sc->GetBuffer(0, __uuidof(ID3D11Texture2D), (void**)&bb);
  ID3D11RenderTargetView* rtv = nullptr;
  dev->CreateRenderTargetView(bb, nullptr, &rtv);
  D3D11_TEXTURE2D_DESC td;
  bb->GetDesc(&td);
  td.Usage = D3D11_USAGE_STAGING;
  td.BindFlags = 0;
  td.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
  td.MiscFlags = 0;
  ID3D11Texture2D* st = nullptr;
  dev->CreateTexture2D(&td, nullptr, &st);
  int result = 2;
  for (int f = 0; f < FRAMES; f++) {
    pump();
    const float blue[4] = { 0, 0, 1, 1 };
    ctx->OMSetRenderTargets(1, &rtv, nullptr);
    ctx->ClearRenderTargetView(rtv, blue);
    sc->Present(0, 0);
    if (f == FRAMES - 1) {
      // con flip, tras Present el búfer 0 tiene el fotograma anterior (también con barra)
      ctx->CopyResource(st, bb);
      D3D11_MAPPED_SUBRESOURCE mp;
      if (SUCCEEDED(ctx->Map(st, 0, D3D11_MAP_READ, 0, &mp))) {
        Map m = { (unsigned char*)mp.pData, (int)mp.RowPitch, 0, 1, 2 };
        result = check(mapPixel, &m);
        ctx->Unmap(st, 0);
      }
    }
    Sleep(30);
  }
  return result;
}

// ---------------- DirectX 12 ----------------
static int runD3D12(HWND hw) {
  IDXGIFactory4* factory = nullptr;
  if (FAILED(CreateDXGIFactory1(__uuidof(IDXGIFactory4), (void**)&factory))) { printf("sin DXGI 1.4\n"); return 1; }
  ID3D12Device* dev = nullptr;
  HRESULT hr = D3D12CreateDevice(nullptr, D3D_FEATURE_LEVEL_11_0, __uuidof(ID3D12Device), (void**)&dev);
  if (FAILED(hr)) {
    IDXGIAdapter* warp = nullptr;
    factory->EnumWarpAdapter(__uuidof(IDXGIAdapter), (void**)&warp);
    hr = D3D12CreateDevice(warp, D3D_FEATURE_LEVEL_11_0, __uuidof(ID3D12Device), (void**)&dev);
  }
  if (FAILED(hr)) { printf("no se pudo crear DirectX 12: %08lx\n", (unsigned long)hr); return 1; }
  D3D12_COMMAND_QUEUE_DESC qd = {};
  qd.Type = D3D12_COMMAND_LIST_TYPE_DIRECT;
  ID3D12CommandQueue* q = nullptr;
  dev->CreateCommandQueue(&qd, __uuidof(ID3D12CommandQueue), (void**)&q);
  DXGI_SWAP_CHAIN_DESC1 sd = {};
  sd.Width = W;
  sd.Height = H;
  sd.Format = DXGI_FORMAT_R8G8B8A8_UNORM;
  sd.SampleDesc.Count = 1;
  sd.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT;
  sd.BufferCount = 2;
  sd.SwapEffect = DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL; // conserva la imagen tras Present
  IDXGISwapChain1* sc1 = nullptr;
  hr = factory->CreateSwapChainForHwnd(q, hw, &sd, nullptr, nullptr, &sc1);
  if (FAILED(hr)) { printf("no se pudo crear la swapchain de DirectX 12: %08lx\n", (unsigned long)hr); return 1; }
  IDXGISwapChain3* sc = nullptr;
  sc1->QueryInterface(__uuidof(IDXGISwapChain3), (void**)&sc);
  ready("DirectX 12");

  D3D12_DESCRIPTOR_HEAP_DESC hd = {};
  hd.Type = D3D12_DESCRIPTOR_HEAP_TYPE_RTV;
  hd.NumDescriptors = 2;
  ID3D12DescriptorHeap* heap = nullptr;
  dev->CreateDescriptorHeap(&hd, __uuidof(ID3D12DescriptorHeap), (void**)&heap);
  UINT inc = dev->GetDescriptorHandleIncrementSize(D3D12_DESCRIPTOR_HEAP_TYPE_RTV);
  ID3D12Resource* bufs[2] = {};
  D3D12_CPU_DESCRIPTOR_HANDLE rtv[2];
  for (int i = 0; i < 2; i++) {
    sc->GetBuffer(i, __uuidof(ID3D12Resource), (void**)&bufs[i]);
    rtv[i] = heap->GetCPUDescriptorHandleForHeapStart();
    rtv[i].ptr += i * inc;
    dev->CreateRenderTargetView(bufs[i], nullptr, rtv[i]);
  }
  ID3D12CommandAllocator* alloc = nullptr;
  dev->CreateCommandAllocator(D3D12_COMMAND_LIST_TYPE_DIRECT, __uuidof(ID3D12CommandAllocator), (void**)&alloc);
  ID3D12GraphicsCommandList* list = nullptr;
  dev->CreateCommandList(0, D3D12_COMMAND_LIST_TYPE_DIRECT, alloc, nullptr, __uuidof(ID3D12GraphicsCommandList), (void**)&list);
  list->Close();
  ID3D12Fence* fence = nullptr;
  dev->CreateFence(0, D3D12_FENCE_FLAG_NONE, __uuidof(ID3D12Fence), (void**)&fence);
  HANDLE ev = CreateEventW(nullptr, FALSE, FALSE, nullptr);
  UINT64 fv = 0;
  auto waitGpu = [&]() {
    q->Signal(fence, ++fv);
    if (fence->GetCompletedValue() < fv) { fence->SetEventOnCompletion(fv, ev); WaitForSingleObject(ev, 5000); }
  };
  auto transition = [&](ID3D12Resource* r, D3D12_RESOURCE_STATES a, D3D12_RESOURCE_STATES b) {
    D3D12_RESOURCE_BARRIER br = {};
    br.Type = D3D12_RESOURCE_BARRIER_TYPE_TRANSITION;
    br.Transition.pResource = r;
    br.Transition.Subresource = D3D12_RESOURCE_BARRIER_ALL_SUBRESOURCES;
    br.Transition.StateBefore = a;
    br.Transition.StateAfter = b;
    list->ResourceBarrier(1, &br);
  };

  // búfer para leer la imagen
  D3D12_RESOURCE_DESC bd = bufs[0]->GetDesc();
  D3D12_PLACED_SUBRESOURCE_FOOTPRINT fp;
  UINT64 total = 0;
  dev->GetCopyableFootprints(&bd, 0, 1, 0, &fp, nullptr, nullptr, &total);
  D3D12_HEAP_PROPERTIES hp = {};
  hp.Type = D3D12_HEAP_TYPE_READBACK;
  D3D12_RESOURCE_DESC rd = {};
  rd.Dimension = D3D12_RESOURCE_DIMENSION_BUFFER;
  rd.Width = total;
  rd.Height = 1;
  rd.DepthOrArraySize = 1;
  rd.MipLevels = 1;
  rd.SampleDesc.Count = 1;
  rd.Layout = D3D12_TEXTURE_LAYOUT_ROW_MAJOR;
  ID3D12Resource* readback = nullptr;
  dev->CreateCommittedResource(&hp, D3D12_HEAP_FLAG_NONE, &rd, D3D12_RESOURCE_STATE_COPY_DEST, nullptr, __uuidof(ID3D12Resource), (void**)&readback);

  int result = 2;
  for (int f = 0; f < FRAMES; f++) {
    pump();
    UINT i = sc->GetCurrentBackBufferIndex();
    alloc->Reset();
    list->Reset(alloc, nullptr);
    transition(bufs[i], D3D12_RESOURCE_STATE_PRESENT, D3D12_RESOURCE_STATE_RENDER_TARGET);
    const float blue[4] = { 0, 0, 1, 1 };
    list->ClearRenderTargetView(rtv[i], blue, 0, nullptr);
    transition(bufs[i], D3D12_RESOURCE_STATE_RENDER_TARGET, D3D12_RESOURCE_STATE_PRESENT);
    list->Close();
    ID3D12CommandList* lists[] = { list };
    q->ExecuteCommandLists(1, lists);
    sc->Present(0, 0);
    waitGpu();
    if (f == FRAMES - 1) {
      alloc->Reset();
      list->Reset(alloc, nullptr);
      transition(bufs[i], D3D12_RESOURCE_STATE_PRESENT, D3D12_RESOURCE_STATE_COPY_SOURCE);
      D3D12_TEXTURE_COPY_LOCATION dst = {}, src = {};
      dst.pResource = readback;
      dst.Type = D3D12_TEXTURE_COPY_TYPE_PLACED_FOOTPRINT;
      dst.PlacedFootprint = fp;
      src.pResource = bufs[i];
      src.Type = D3D12_TEXTURE_COPY_TYPE_SUBRESOURCE_INDEX;
      list->CopyTextureRegion(&dst, 0, 0, 0, &src, nullptr);
      transition(bufs[i], D3D12_RESOURCE_STATE_COPY_SOURCE, D3D12_RESOURCE_STATE_PRESENT);
      list->Close();
      q->ExecuteCommandLists(1, lists);
      waitGpu();
      void* p = nullptr;
      if (SUCCEEDED(readback->Map(0, nullptr, &p))) {
        Map m = { (unsigned char*)p + fp.Offset, (int)fp.Footprint.RowPitch, 0, 1, 2 };
        result = check(mapPixel, &m);
        D3D12_RANGE none = { 0, 0 };
        readback->Unmap(0, &none);
      }
    }
    Sleep(30);
  }
  return result;
}

// ---------------- DirectX 9 ----------------
static int runD3D9(HWND hw, bool ex) {
  IDirect3D9* d3d = nullptr;
  IDirect3D9Ex* d3dEx = nullptr;
  if (ex) {
    if (FAILED(Direct3DCreate9Ex(D3D_SDK_VERSION, &d3dEx))) { printf("sin Direct3D 9Ex\n"); return 1; }
    d3d = d3dEx;
  } else {
    d3d = Direct3DCreate9(D3D_SDK_VERSION);
  }
  if (!d3d) { printf("sin Direct3D 9\n"); return 1; }
  D3DPRESENT_PARAMETERS pp = {};
  pp.Windowed = TRUE;
  pp.SwapEffect = D3DSWAPEFFECT_COPY; // conserva la imagen tras Present
  pp.BackBufferFormat = D3DFMT_X8R8G8B8;
  pp.BackBufferWidth = W;
  pp.BackBufferHeight = H;
  pp.BackBufferCount = 1;
  pp.hDeviceWindow = hw;
  pp.PresentationInterval = D3DPRESENT_INTERVAL_IMMEDIATE;
  IDirect3DDevice9* dev = nullptr;
  HRESULT hr;
  if (ex) hr = d3dEx->CreateDeviceEx(D3DADAPTER_DEFAULT, D3DDEVTYPE_HAL, hw, D3DCREATE_SOFTWARE_VERTEXPROCESSING, &pp, nullptr, (IDirect3DDevice9Ex**)&dev);
  else hr = d3d->CreateDevice(D3DADAPTER_DEFAULT, D3DDEVTYPE_HAL, hw, D3DCREATE_SOFTWARE_VERTEXPROCESSING, &pp, &dev);
  if (FAILED(hr)) { printf("no se pudo crear DirectX 9: %08lx\n", (unsigned long)hr); return 1; }
  ready(ex ? "DirectX 9Ex" : "DirectX 9");
  IDirect3DSurface9* sys = nullptr;
  dev->CreateOffscreenPlainSurface(W, H, D3DFMT_X8R8G8B8, D3DPOOL_SYSTEMMEM, &sys, nullptr);
  int result = 2;
  for (int f = 0; f < FRAMES; f++) {
    pump();
    dev->Clear(0, nullptr, D3DCLEAR_TARGET, D3DCOLOR_XRGB(0, 0, 255), 1.0f, 0);
    dev->BeginScene();
    dev->EndScene();
    dev->Present(nullptr, nullptr, nullptr, nullptr);
    if (f == FRAMES - 1) {
      IDirect3DSurface9* bb = nullptr;
      dev->GetBackBuffer(0, 0, D3DBACKBUFFER_TYPE_MONO, &bb);
      D3DLOCKED_RECT lr;
      if (bb && SUCCEEDED(dev->GetRenderTargetData(bb, sys)) && SUCCEEDED(sys->LockRect(&lr, nullptr, D3DLOCK_READONLY))) {
        Map m = { (unsigned char*)lr.pBits, (int)lr.Pitch, 2, 1, 0 }; // B, G, R, X
        result = check(mapPixel, &m);
        sys->UnlockRect();
      }
      if (bb) bb->Release();
    }
    Sleep(30);
  }
  return result;
}

// ---------------- OpenGL ----------------
struct GlRead { unsigned char* p; };
static void glPixel(void* c, int x, int y, int rgb[3]) {
  unsigned char* q = ((GlRead*)c)->p + ((H - 1 - y) * W + x) * 4; // OpenGL cuenta desde abajo
  rgb[0] = q[0]; rgb[1] = q[1]; rgb[2] = q[2];
}

static int runGL(HWND hw) {
  HDC dc = GetDC(hw);
  PIXELFORMATDESCRIPTOR pfd = {};
  pfd.nSize = sizeof(pfd);
  pfd.nVersion = 1;
  pfd.dwFlags = PFD_DRAW_TO_WINDOW | PFD_SUPPORT_OPENGL | PFD_DOUBLEBUFFER | PFD_SWAP_COPY;
  pfd.iPixelType = PFD_TYPE_RGBA;
  pfd.cColorBits = 32;
  pfd.cAlphaBits = 8;
  int pf = ChoosePixelFormat(dc, &pfd);
  if (!pf || !SetPixelFormat(dc, pf, &pfd)) { printf("sin formato de píxel de OpenGL\n"); return 1; }
  DescribePixelFormat(dc, pf, sizeof(pfd), &pfd);
  HGLRC ctx = wglCreateContext(dc);
  if (!ctx || !wglMakeCurrent(dc, ctx)) { printf("no se pudo crear OpenGL\n"); return 1; }
  bool copySwap = (pfd.dwFlags & PFD_SWAP_COPY) != 0;
  printf("OpenGL %s (%s), intercambio por copia: %s\n", (const char*)glGetString(GL_VERSION), (const char*)glGetString(GL_RENDERER), copySwap ? "sí" : "no");
  ready("OpenGL");
  static unsigned char px[W * H * 4];
  int result = 2;
  for (int f = 0; f < FRAMES; f++) {
    pump();
    glViewport(0, 0, W, H);
    glClearColor(0, 0, 1, 1);
    glClear(GL_COLOR_BUFFER_BIT);
    SwapBuffers(dc);
    if (f == FRAMES - 1) {
      glFinish();
      glReadBuffer(copySwap ? GL_BACK : GL_FRONT);
      glPixelStorei(GL_PACK_ALIGNMENT, 4);
      glReadPixels(0, 0, W, H, GL_RGBA, GL_UNSIGNED_BYTE, px);
      GlRead r = { px };
      result = check(glPixel, &r);
    }
    Sleep(30);
  }
  wglMakeCurrent(nullptr, nullptr);
  wglDeleteContext(ctx);
  return result;
}

int main(int argc, char** argv) {
  const char* mode = argc > 1 ? argv[1] : "d3d11-flip";
  HWND hw = makeWindow();
  int r;
  if (!strcmp(mode, "d3d11-flip")) r = runD3D11(hw, true);
  else if (!strcmp(mode, "d3d11-bitblt")) r = runD3D11(hw, false);
  else if (!strcmp(mode, "d3d12")) r = runD3D12(hw);
  else if (!strcmp(mode, "d3d9")) r = runD3D9(hw, false);
  else if (!strcmp(mode, "d3d9ex")) r = runD3D9(hw, true);
  else if (!strcmp(mode, "gl")) r = runGL(hw);
  else { printf("modo desconocido: %s\n", mode); r = 1; }
  fflush(stdout);
  return r;
}
