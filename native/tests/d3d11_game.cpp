// Prueba: "juego" DirectX 11 que pinta todo de azul durante unos segundos y, al
// final, lee su propia imagen. Con la barra cargada, la franja izquierda sale roja.
//   d3d11_game.exe [flip]
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <d3d11.h>
#include <stdio.h>
#include <string.h>

int main(int argc, char** argv) {
  bool flip = argc > 1 && strcmp(argv[1], "flip") == 0;
  WNDCLASSW wc = {};
  wc.lpfnWndProc = DefWindowProcW;
  wc.hInstance = GetModuleHandleW(nullptr);
  wc.lpszClassName = L"AuroraTestGame";
  RegisterClassW(&wc);
  HWND hw = CreateWindowW(L"AuroraTestGame", L"juego de prueba", WS_OVERLAPPEDWINDOW | WS_VISIBLE, 0, 0, 656, 519, nullptr, nullptr, wc.hInstance, nullptr);
  DXGI_SWAP_CHAIN_DESC sd = {};
  sd.BufferCount = flip ? 2 : 1;
  sd.BufferDesc.Width = 640;
  sd.BufferDesc.Height = 480;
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
  printf("juego listo (pid %lu, %s)\n", GetCurrentProcessId(), flip ? "flip" : "bitblt");
  fflush(stdout);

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

  const int frames = 400; // ~12 s
  int result = 2;
  for (int f = 0; f < frames; f++) {
    MSG m;
    while (PeekMessageW(&m, nullptr, 0, 0, PM_REMOVE)) DispatchMessageW(&m);
    const float blue[4] = { 0, 0, 1, 1 };
    ctx->OMSetRenderTargets(1, &rtv, nullptr);
    ctx->ClearRenderTargetView(rtv, blue);
    sc->Present(0, 0);
    if (f == frames - 1) {
      // con flip, tras Present el búfer 0 tiene el fotograma anterior (también con barra)
      ctx->CopyResource(st, bb);
      D3D11_MAPPED_SUBRESOURCE mp;
      if (SUCCEEDED(ctx->Map(st, 0, D3D11_MAP_READ, 0, &mp))) {
        auto px = [&](int x, int y) { return (unsigned char*)mp.pData + y * mp.RowPitch + x * 4; };
        unsigned char* a = px(10, 240);   // dentro de la barra (192 px de ancho a 480 de alto)
        unsigned char* b = px(150, 240);
        unsigned char* c = px(500, 240);  // fuera
        printf("pixeles: (10,240)=%d,%d,%d (150,240)=%d,%d,%d (500,240)=%d,%d,%d\n", a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
        bool red = a[0] > 200 && a[2] < 60 && b[0] > 200 && b[2] < 60;
        bool blueOutside = c[2] > 200 && c[0] < 60;
        result = red && blueOutside ? 0 : 3;
        printf(result == 0 ? "OK: la barra se dibuja dentro del juego\n" : "FALLO: no se ve la barra\n");
        ctx->Unmap(st, 0);
      }
    }
    Sleep(30);
  }
  fflush(stdout);
  return result;
}
