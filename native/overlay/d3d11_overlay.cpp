// Barra rápida de Aurora dentro de juegos DirectX 11.
//
// Aurora carga esta DLL en el juego (solo en los juegos en los que lo activas).
// La DLL engancha IDXGISwapChain::Present y, cuando la barra está abierta, dibuja
// el último fotograma que Aurora dejó en la memoria compartida encima de la imagen
// del juego, justo antes de mostrarla. El juego no pierde el foco ni sale de
// pantalla completa. Cuando la barra está cerrada no se dibuja nada.

#include "shared.h"
#include "input_block.h"
#include "MinHook.h"

#include <d3d11.h>
#include <dxgi1_2.h>
#include <d3dcompiler.h>

namespace {

typedef HRESULT(STDMETHODCALLTYPE* PresentFn)(IDXGISwapChain*, UINT, UINT);
typedef HRESULT(STDMETHODCALLTYPE* Present1Fn)(IDXGISwapChain1*, UINT, UINT, const DXGI_PRESENT_PARAMETERS*);
typedef HRESULT(WINAPI* CreateDevAndSwapFn)(IDXGIAdapter*, D3D_DRIVER_TYPE, HMODULE, UINT, const D3D_FEATURE_LEVEL*, UINT, UINT,
                                            const DXGI_SWAP_CHAIN_DESC*, IDXGISwapChain**, ID3D11Device**, D3D_FEATURE_LEVEL*,
                                            ID3D11DeviceContext**);
typedef HRESULT(WINAPI* D3DCompileFn)(LPCVOID, SIZE_T, LPCSTR, const D3D_SHADER_MACRO*, ID3DInclude*, LPCSTR, LPCSTR, UINT, UINT,
                                      ID3DBlob**, ID3DBlob**);

PresentFn g_oPresent = nullptr;
Present1Fn g_oPresent1 = nullptr;
DWORD g_tlsDepth = TLS_OUT_OF_INDEXES;
HMODULE g_module = nullptr;

template <class T> void safeRelease(T*& p) { if (p) { p->Release(); p = nullptr; } }

const char kShader[] =
  "cbuffer CB : register(b0) { float4 rect; float4 opts; };\n"
  "struct VSO { float4 pos : SV_POSITION; float2 uv : TEXCOORD0; float lin : TEXCOORD1; };\n"
  "VSO vs_main(uint id : SV_VertexID) {\n"
  "  float2 t = float2(id & 1, id >> 1);\n"
  "  VSO o;\n"
  "  o.pos = float4(lerp(rect.x, rect.z, t.x), lerp(rect.y, rect.w, t.y), 0, 1);\n"
  "  o.uv = t; o.lin = opts.x;\n"
  "  return o;\n"
  "}\n"
  "Texture2D tex : register(t0);\n"
  "SamplerState smp : register(s0);\n"
  "float4 ps_main(VSO i) : SV_Target {\n"
  "  float4 c = tex.Sample(smp, i.uv);\n"
  "  if (i.lin > 0.5) {\n"
  "    float a = max(c.a, 0.0001);\n"
  "    c.rgb = pow(saturate(c.rgb / a), 2.2) * c.a;\n" // sRGB → lineal (pantallas sRGB/HDR)
  "  }\n"
  "  return c;\n"
  "}\n";

struct Renderer {
  ID3D11Device* dev = nullptr;
  ID3D11VertexShader* vs = nullptr;
  ID3D11PixelShader* ps = nullptr;
  ID3D11Buffer* cb = nullptr;
  ID3D11SamplerState* samp = nullptr;
  ID3D11BlendState* blend = nullptr;
  ID3D11RasterizerState* rs = nullptr;
  ID3D11DepthStencilState* dss = nullptr;
  ID3D11Texture2D* tex = nullptr;
  ID3D11ShaderResourceView* srv = nullptr;
  UINT texW = 0, texH = 0;
  UINT frameW = 0, frameH = 0;
  uint32_t lastSeq = 0xFFFFFFFFu;
  bool hasFrame = false;
  bool broken = false;

  void releaseAll() {
    safeRelease(srv); safeRelease(tex); safeRelease(dss); safeRelease(rs); safeRelease(blend);
    safeRelease(samp); safeRelease(cb); safeRelease(ps); safeRelease(vs); safeRelease(dev);
    texW = texH = frameW = frameH = 0;
    lastSeq = 0xFFFFFFFFu;
    hasFrame = false;
    broken = false;
  }
} R;

bool createResources(ID3D11Device* dev) {
  R.releaseAll();
  R.dev = dev;
  dev->AddRef();

  HMODULE dc = LoadLibraryW(L"d3dcompiler_47.dll");
  D3DCompileFn compile = dc ? (D3DCompileFn)GetProcAddress(dc, "D3DCompile") : nullptr;
  if (!compile) return false;
  ID3DBlob *vsb = nullptr, *psb = nullptr, *err = nullptr;
  HRESULT hr = compile(kShader, sizeof(kShader) - 1, "aurora", nullptr, nullptr, "vs_main", "vs_4_0", 0, 0, &vsb, &err);
  safeRelease(err);
  if (FAILED(hr)) return false;
  hr = compile(kShader, sizeof(kShader) - 1, "aurora", nullptr, nullptr, "ps_main", "ps_4_0", 0, 0, &psb, &err);
  safeRelease(err);
  if (FAILED(hr)) { safeRelease(vsb); return false; }
  hr = dev->CreateVertexShader(vsb->GetBufferPointer(), vsb->GetBufferSize(), nullptr, &R.vs);
  if (SUCCEEDED(hr)) hr = dev->CreatePixelShader(psb->GetBufferPointer(), psb->GetBufferSize(), nullptr, &R.ps);
  safeRelease(vsb);
  safeRelease(psb);
  if (FAILED(hr)) return false;

  D3D11_BUFFER_DESC bd = {};
  bd.ByteWidth = 32;
  bd.Usage = D3D11_USAGE_DYNAMIC;
  bd.BindFlags = D3D11_BIND_CONSTANT_BUFFER;
  bd.CPUAccessFlags = D3D11_CPU_ACCESS_WRITE;
  if (FAILED(dev->CreateBuffer(&bd, nullptr, &R.cb))) return false;

  D3D11_SAMPLER_DESC sd = {};
  sd.Filter = D3D11_FILTER_MIN_MAG_MIP_LINEAR;
  sd.AddressU = sd.AddressV = sd.AddressW = D3D11_TEXTURE_ADDRESS_CLAMP;
  sd.ComparisonFunc = D3D11_COMPARISON_NEVER;
  sd.MaxLOD = D3D11_FLOAT32_MAX;
  if (FAILED(dev->CreateSamplerState(&sd, &R.samp))) return false;

  // alfa premultiplicado (así lo da Chromium)
  D3D11_BLEND_DESC bl = {};
  bl.RenderTarget[0].BlendEnable = TRUE;
  bl.RenderTarget[0].SrcBlend = D3D11_BLEND_ONE;
  bl.RenderTarget[0].DestBlend = D3D11_BLEND_INV_SRC_ALPHA;
  bl.RenderTarget[0].BlendOp = D3D11_BLEND_OP_ADD;
  bl.RenderTarget[0].SrcBlendAlpha = D3D11_BLEND_ONE;
  bl.RenderTarget[0].DestBlendAlpha = D3D11_BLEND_INV_SRC_ALPHA;
  bl.RenderTarget[0].BlendOpAlpha = D3D11_BLEND_OP_ADD;
  bl.RenderTarget[0].RenderTargetWriteMask = D3D11_COLOR_WRITE_ENABLE_ALL;
  if (FAILED(dev->CreateBlendState(&bl, &R.blend))) return false;

  D3D11_RASTERIZER_DESC rd = {};
  rd.FillMode = D3D11_FILL_SOLID;
  rd.CullMode = D3D11_CULL_NONE;
  rd.DepthClipEnable = TRUE;
  if (FAILED(dev->CreateRasterizerState(&rd, &R.rs))) return false;

  D3D11_DEPTH_STENCIL_DESC ds = {};
  ds.DepthEnable = FALSE;
  ds.DepthWriteMask = D3D11_DEPTH_WRITE_MASK_ZERO;
  ds.DepthFunc = D3D11_COMPARISON_ALWAYS;
  ds.StencilEnable = FALSE;
  if (FAILED(dev->CreateDepthStencilState(&ds, &R.dss))) return false;
  return true;
}

// ---- subida del fotograma de la barra a la textura ----
struct UploadCtx {
  ID3D11DeviceContext* ctx;
  D3D11_MAPPED_SUBRESOURCE map;
  bool mapped;
};

int prepareTexture(void* p, uint32_t w, uint32_t h) {
  UploadCtx* u = (UploadCtx*)p;
  if (!R.tex || R.texW != w || R.texH != h) {
    safeRelease(R.srv);
    safeRelease(R.tex);
    D3D11_TEXTURE2D_DESC td = {};
    td.Width = w;
    td.Height = h;
    td.MipLevels = 1;
    td.ArraySize = 1;
    td.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    td.SampleDesc.Count = 1;
    td.Usage = D3D11_USAGE_DYNAMIC;
    td.BindFlags = D3D11_BIND_SHADER_RESOURCE;
    td.CPUAccessFlags = D3D11_CPU_ACCESS_WRITE;
    if (FAILED(R.dev->CreateTexture2D(&td, nullptr, &R.tex))) return 0;
    if (FAILED(R.dev->CreateShaderResourceView(R.tex, nullptr, &R.srv))) { safeRelease(R.tex); return 0; }
    R.texW = w;
    R.texH = h;
    R.hasFrame = false;
  }
  if (FAILED(u->ctx->Map(R.tex, 0, D3D11_MAP_WRITE_DISCARD, 0, &u->map))) return 0;
  u->mapped = true;
  return 1;
}

void copyRow(void* p, uint32_t row, const uint8_t* src, uint32_t bytes) {
  UploadCtx* u = (UploadCtx*)p;
  memcpy((uint8_t*)u->map.pData + (size_t)row * u->map.RowPitch, src, bytes);
}

// ---- guardar y restaurar el estado del juego (como hace Dear ImGui) ----
struct StateBackup {
  UINT scissorCount, viewportCount;
  D3D11_RECT scissors[D3D11_VIEWPORT_AND_SCISSORRECT_OBJECT_COUNT_PER_PIPELINE];
  D3D11_VIEWPORT viewports[D3D11_VIEWPORT_AND_SCISSORRECT_OBJECT_COUNT_PER_PIPELINE];
  ID3D11RasterizerState* rs;
  ID3D11BlendState* blend;
  FLOAT blendFactor[4];
  UINT sampleMask;
  UINT stencilRef;
  ID3D11DepthStencilState* dss;
  ID3D11ShaderResourceView* psSrv;
  ID3D11SamplerState* psSampler;
  ID3D11PixelShader* ps;
  ID3D11VertexShader* vs;
  ID3D11GeometryShader* gs;
  ID3D11HullShader* hs;
  ID3D11DomainShader* ds;
  UINT psInstCount, vsInstCount, gsInstCount, hsInstCount, dsInstCount;
  ID3D11ClassInstance *psInst[256], *vsInst[256], *gsInst[256], *hsInst[256], *dsInst[256];
  D3D11_PRIMITIVE_TOPOLOGY topology;
  ID3D11Buffer *indexBuffer, *vertexBuffer, *vsCb;
  UINT indexOffset, vertexStride, vertexOffset;
  DXGI_FORMAT indexFormat;
  ID3D11InputLayout* inputLayout;
  ID3D11RenderTargetView* rtvs[D3D11_SIMULTANEOUS_RENDER_TARGET_COUNT];
  ID3D11DepthStencilView* dsv;
};

void backup(ID3D11DeviceContext* c, StateBackup& b) {
  b.scissorCount = b.viewportCount = D3D11_VIEWPORT_AND_SCISSORRECT_OBJECT_COUNT_PER_PIPELINE;
  c->RSGetScissorRects(&b.scissorCount, b.scissors);
  c->RSGetViewports(&b.viewportCount, b.viewports);
  c->RSGetState(&b.rs);
  c->OMGetBlendState(&b.blend, b.blendFactor, &b.sampleMask);
  c->OMGetDepthStencilState(&b.dss, &b.stencilRef);
  c->OMGetRenderTargets(D3D11_SIMULTANEOUS_RENDER_TARGET_COUNT, b.rtvs, &b.dsv);
  c->PSGetShaderResources(0, 1, &b.psSrv);
  c->PSGetSamplers(0, 1, &b.psSampler);
  b.psInstCount = b.vsInstCount = b.gsInstCount = b.hsInstCount = b.dsInstCount = 256;
  c->PSGetShader(&b.ps, b.psInst, &b.psInstCount);
  c->VSGetShader(&b.vs, b.vsInst, &b.vsInstCount);
  c->GSGetShader(&b.gs, b.gsInst, &b.gsInstCount);
  c->HSGetShader(&b.hs, b.hsInst, &b.hsInstCount);
  c->DSGetShader(&b.ds, b.dsInst, &b.dsInstCount);
  c->VSGetConstantBuffers(0, 1, &b.vsCb);
  c->IAGetPrimitiveTopology(&b.topology);
  c->IAGetIndexBuffer(&b.indexBuffer, &b.indexFormat, &b.indexOffset);
  c->IAGetVertexBuffers(0, 1, &b.vertexBuffer, &b.vertexStride, &b.vertexOffset);
  c->IAGetInputLayout(&b.inputLayout);
}

void restore(ID3D11DeviceContext* c, StateBackup& b) {
  c->RSSetScissorRects(b.scissorCount, b.scissors);
  c->RSSetViewports(b.viewportCount, b.viewports);
  c->RSSetState(b.rs); safeRelease(b.rs);
  c->OMSetBlendState(b.blend, b.blendFactor, b.sampleMask); safeRelease(b.blend);
  c->OMSetDepthStencilState(b.dss, b.stencilRef); safeRelease(b.dss);
  c->OMSetRenderTargets(D3D11_SIMULTANEOUS_RENDER_TARGET_COUNT, b.rtvs, b.dsv);
  for (auto& r : b.rtvs) safeRelease(r);
  safeRelease(b.dsv);
  c->PSSetShaderResources(0, 1, &b.psSrv); safeRelease(b.psSrv);
  c->PSSetSamplers(0, 1, &b.psSampler); safeRelease(b.psSampler);
  c->PSSetShader(b.ps, b.psInst, b.psInstCount); safeRelease(b.ps);
  for (UINT i = 0; i < b.psInstCount; i++) safeRelease(b.psInst[i]);
  c->VSSetShader(b.vs, b.vsInst, b.vsInstCount); safeRelease(b.vs);
  for (UINT i = 0; i < b.vsInstCount; i++) safeRelease(b.vsInst[i]);
  c->GSSetShader(b.gs, b.gsInst, b.gsInstCount); safeRelease(b.gs);
  for (UINT i = 0; i < b.gsInstCount; i++) safeRelease(b.gsInst[i]);
  c->HSSetShader(b.hs, b.hsInst, b.hsInstCount); safeRelease(b.hs);
  for (UINT i = 0; i < b.hsInstCount; i++) safeRelease(b.hsInst[i]);
  c->DSSetShader(b.ds, b.dsInst, b.dsInstCount); safeRelease(b.ds);
  for (UINT i = 0; i < b.dsInstCount; i++) safeRelease(b.dsInst[i]);
  c->VSSetConstantBuffers(0, 1, &b.vsCb); safeRelease(b.vsCb);
  c->IASetPrimitiveTopology(b.topology);
  c->IASetIndexBuffer(b.indexBuffer, b.indexFormat, b.indexOffset); safeRelease(b.indexBuffer);
  c->IASetVertexBuffers(0, 1, &b.vertexBuffer, &b.vertexStride, &b.vertexOffset); safeRelease(b.vertexBuffer);
  c->IASetInputLayout(b.inputLayout); safeRelease(b.inputLayout);
}

// formato con el que se puede pintar en la imagen del juego
DXGI_FORMAT rtvFormat(DXGI_FORMAT f, bool* linear) {
  *linear = false;
  switch (f) {
    case DXGI_FORMAT_R8G8B8A8_TYPELESS: return DXGI_FORMAT_R8G8B8A8_UNORM;
    case DXGI_FORMAT_B8G8R8A8_TYPELESS: return DXGI_FORMAT_B8G8R8A8_UNORM;
    case DXGI_FORMAT_R10G10B10A2_TYPELESS: return DXGI_FORMAT_R10G10B10A2_UNORM;
    case DXGI_FORMAT_R16G16B16A16_TYPELESS: *linear = true; return DXGI_FORMAT_R16G16B16A16_FLOAT;
    case DXGI_FORMAT_R16G16B16A16_FLOAT: *linear = true; return f;
    case DXGI_FORMAT_R8G8B8A8_UNORM_SRGB:
    case DXGI_FORMAT_B8G8R8A8_UNORM_SRGB: *linear = true; return f;
    default: return f;
  }
}

void drawOverlay(IDXGISwapChain* sc) {
  AuroraShm* s = aurora_shm();
  if (!s) return;

  ID3D11Device* dev = nullptr;
  if (FAILED(sc->GetDevice(__uuidof(ID3D11Device), (void**)&dev)) || !dev) {
    // DirectX 12 u otra API: aquí no se puede dibujar (Aurora usará la barra normal)
    if (s->gamePid != GetCurrentProcessId() || s->api == AURORA_API_NONE) {
      s->gamePid = GetCurrentProcessId();
      s->error = AURORA_ERR_NOT_D3D11;
    }
    return;
  }

  ID3D11Texture2D* bb = nullptr;
  if (FAILED(sc->GetBuffer(0, __uuidof(ID3D11Texture2D), (void**)&bb)) || !bb) { dev->Release(); return; }
  D3D11_TEXTURE2D_DESC bd;
  bb->GetDesc(&bd);
  aurora_heartbeat(s, AURORA_API_D3D11, bd.Width, bd.Height, (uint32_t)bd.Format);

  if (!aurora_visible(s)) { bb->Release(); dev->Release(); return; }

  if (dev != R.dev) {
    if (!createResources(dev)) {
      R.broken = true;
      s->error = AURORA_ERR_SHADER;
    }
  }
  dev->Release();
  if (R.broken) { bb->Release(); return; }

  ID3D11DeviceContext* ctx = nullptr;
  R.dev->GetImmediateContext(&ctx);

  // fotograma nuevo de la barra
  UploadCtx up = { ctx, {}, false };
  uint32_t w = 0, h = 0;
  int got = aurora_read_frame(s, &R.lastSeq, &w, &h, prepareTexture, copyRow, &up);
  if (up.mapped) ctx->Unmap(R.tex, 0);
  if (got) { R.hasFrame = true; R.frameW = w; R.frameH = h; }

  if (R.hasFrame && R.srv) {
    bool linear = false;
    D3D11_RENDER_TARGET_VIEW_DESC rd = {};
    rd.Format = rtvFormat(bd.Format, &linear);
    rd.ViewDimension = bd.SampleDesc.Count > 1 ? D3D11_RTV_DIMENSION_TEXTURE2DMS : D3D11_RTV_DIMENSION_TEXTURE2D;
    ID3D11RenderTargetView* rtv = nullptr;
    if (SUCCEEDED(R.dev->CreateRenderTargetView(bb, &rd, &rtv)) && rtv) {
      // la barra ocupa todo el alto, pegada a la izquierda (igual que en Aurora)
      float pw = (float)R.frameW * ((float)bd.Height / (float)R.frameH);
      if (pw > (float)bd.Width) pw = (float)bd.Width;
      float rect[8] = { -1.0f, 1.0f, -1.0f + 2.0f * pw / (float)bd.Width, -1.0f, linear ? 1.0f : 0.0f, 0, 0, 0 };

      static StateBackup b; // grande: mejor fuera de la pila del juego
      backup(ctx, b);

      D3D11_MAPPED_SUBRESOURCE m;
      if (SUCCEEDED(ctx->Map(R.cb, 0, D3D11_MAP_WRITE_DISCARD, 0, &m))) {
        memcpy(m.pData, rect, sizeof(rect));
        ctx->Unmap(R.cb, 0);
      }
      D3D11_VIEWPORT vp = { 0, 0, (float)bd.Width, (float)bd.Height, 0, 1 };
      const float bf[4] = { 0, 0, 0, 0 };
      ctx->OMSetRenderTargets(1, &rtv, nullptr);
      ctx->RSSetViewports(1, &vp);
      ctx->RSSetScissorRects(0, nullptr);
      ctx->RSSetState(R.rs);
      ctx->OMSetBlendState(R.blend, bf, 0xFFFFFFFFu);
      ctx->OMSetDepthStencilState(R.dss, 0);
      ctx->IASetInputLayout(nullptr);
      ctx->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP);
      ID3D11Buffer* nullBuf = nullptr;
      UINT zero = 0;
      ctx->IASetVertexBuffers(0, 1, &nullBuf, &zero, &zero);
      ctx->IASetIndexBuffer(nullptr, DXGI_FORMAT_UNKNOWN, 0);
      ctx->VSSetShader(R.vs, nullptr, 0);
      ctx->VSSetConstantBuffers(0, 1, &R.cb);
      ctx->PSSetShader(R.ps, nullptr, 0);
      ctx->PSSetShaderResources(0, 1, &R.srv);
      ctx->PSSetSamplers(0, 1, &R.samp);
      ctx->GSSetShader(nullptr, nullptr, 0);
      ctx->HSSetShader(nullptr, nullptr, 0);
      ctx->DSSetShader(nullptr, nullptr, 0);
      ctx->Draw(4, 0);

      restore(ctx, b);
      rtv->Release();
      s->drawnSeq = R.lastSeq;
      s->error = AURORA_ERR_NONE;
    }
  }
  ctx->Release();
  bb->Release();
}

// evita dibujar dos veces si Present llama por dentro a Present1 (o al revés)
struct Reentry {
  bool outer;
  Reentry() {
    uintptr_t d = (uintptr_t)TlsGetValue(g_tlsDepth);
    outer = d == 0;
    TlsSetValue(g_tlsDepth, (void*)(d + 1));
  }
  ~Reentry() {
    uintptr_t d = (uintptr_t)TlsGetValue(g_tlsDepth);
    TlsSetValue(g_tlsDepth, (void*)(d ? d - 1 : 0));
  }
};

HRESULT STDMETHODCALLTYPE hkPresent(IDXGISwapChain* sc, UINT sync, UINT flags) {
  Reentry r;
  if (r.outer && !(flags & DXGI_PRESENT_TEST)) drawOverlay(sc);
  return g_oPresent(sc, sync, flags);
}

HRESULT STDMETHODCALLTYPE hkPresent1(IDXGISwapChain1* sc, UINT sync, UINT flags, const DXGI_PRESENT_PARAMETERS* p) {
  Reentry r;
  if (r.outer && !(flags & DXGI_PRESENT_TEST)) drawOverlay(sc);
  return g_oPresent1(sc, sync, flags, p);
}

// Crea un dispositivo de prueba solo para saber dónde están Present y Present1 en dxgi.dll
bool findPresent(void** present, void** present1) {
  HMODULE d3d11 = GetModuleHandleW(L"d3d11.dll");
  if (!d3d11) return false;
  CreateDevAndSwapFn create = (CreateDevAndSwapFn)GetProcAddress(d3d11, "D3D11CreateDeviceAndSwapChain");
  if (!create) return false;

  WNDCLASSEXW wc = { sizeof(wc) };
  wc.lpfnWndProc = DefWindowProcW;
  wc.hInstance = g_module;
  wc.lpszClassName = L"AuroraOverlayProbe";
  RegisterClassExW(&wc);
  HWND hwnd = CreateWindowExW(0, wc.lpszClassName, L"", WS_OVERLAPPEDWINDOW, 0, 0, 64, 64, nullptr, nullptr, wc.hInstance, nullptr);
  if (!hwnd) return false;

  DXGI_SWAP_CHAIN_DESC sd = {};
  sd.BufferCount = 1;
  sd.BufferDesc.Width = 64;
  sd.BufferDesc.Height = 64;
  sd.BufferDesc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
  sd.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT;
  sd.OutputWindow = hwnd;
  sd.SampleDesc.Count = 1;
  sd.Windowed = TRUE;
  sd.SwapEffect = DXGI_SWAP_EFFECT_DISCARD;

  IDXGISwapChain* sc = nullptr;
  ID3D11Device* dev = nullptr;
  ID3D11DeviceContext* ctx = nullptr;
  HRESULT hr = E_FAIL;
  const D3D_DRIVER_TYPE types[] = { D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_WARP };
  for (D3D_DRIVER_TYPE t : types) {
    hr = create(nullptr, t, nullptr, 0, nullptr, 0, D3D11_SDK_VERSION, &sd, &sc, &dev, nullptr, &ctx);
    if (SUCCEEDED(hr)) break;
  }
  bool ok = false;
  if (SUCCEEDED(hr) && sc) {
    void** vt = *(void***)sc;
    *present = vt[8];
    IDXGISwapChain1* sc1 = nullptr;
    if (SUCCEEDED(sc->QueryInterface(__uuidof(IDXGISwapChain1), (void**)&sc1)) && sc1) {
      *present1 = (*(void***)sc1)[22];
      sc1->Release();
    }
    ok = true;
  }
  safeRelease(ctx);
  safeRelease(dev);
  safeRelease(sc);
  DestroyWindow(hwnd);
  UnregisterClassW(wc.lpszClassName, wc.hInstance);
  return ok;
}

DWORD WINAPI init(void*) {
  // el juego puede cargar DirectX un poco después de abrir su ventana
  for (int i = 0; i < 240 && !GetModuleHandleW(L"d3d11.dll"); i++) Sleep(500);
  AuroraShm* s = nullptr;
  for (int i = 0; i < 20 && !(s = aurora_shm()); i++) Sleep(1100);
  if (!GetModuleHandleW(L"d3d11.dll")) {
    if (s) { s->gamePid = GetCurrentProcessId(); s->error = AURORA_ERR_NO_D3D11; }
    return 0;
  }

  void *present = nullptr, *present1 = nullptr;
  if (!findPresent(&present, &present1)) {
    if (s) { s->gamePid = GetCurrentProcessId(); s->error = AURORA_ERR_DUMMY_DEVICE; }
    return 0;
  }
  MH_STATUS st = MH_Initialize();
  if (st != MH_OK && st != MH_ERROR_ALREADY_INITIALIZED) return 0;
  bool hooked = MH_CreateHook(present, (void*)&hkPresent, (void**)&g_oPresent) == MH_OK && MH_EnableHook(present) == MH_OK;
  if (present1 && MH_CreateHook(present1, (void*)&hkPresent1, (void**)&g_oPresent1) == MH_OK) MH_EnableHook(present1);
  if (!hooked) {
    if (s) { s->gamePid = GetCurrentProcessId(); s->error = AURORA_ERR_HOOK; }
    return 0;
  }
  aurora_input_block_start();
  return 0;
}

} // namespace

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
