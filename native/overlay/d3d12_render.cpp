// Barra dentro del juego: DirectX 12.
//
// En DirectX 12 hay que mandar el dibujo a la misma cola de comandos con la que el
// juego muestra la imagen. Se pide a la swapchain; si no la da, se usa la última cola
// "directa" que el juego usó en ExecuteCommandLists (enganchada aquí).
// Todo lo nuestro va en una lista de comandos propia: el estado del juego no se toca.

#include "overlay.h"

#include <d3d12.h>
#include <dxgi1_4.h>
#include <d3dcompiler.h>
#include <float.h>

namespace {

typedef HRESULT(WINAPI* CreateDeviceFn)(IUnknown*, D3D_FEATURE_LEVEL, REFIID, void**);
typedef HRESULT(WINAPI* SerializeFn)(const D3D12_ROOT_SIGNATURE_DESC*, D3D_ROOT_SIGNATURE_VERSION, ID3DBlob**, ID3DBlob**);
typedef HRESULT(WINAPI* CreateFactoryFn)(REFIID, void**);
typedef HRESULT(WINAPI* D3DCompileFn)(LPCVOID, SIZE_T, LPCSTR, const D3D_SHADER_MACRO*, ID3DInclude*, LPCSTR, LPCSTR, UINT, UINT,
                                      ID3DBlob**, ID3DBlob**);
typedef void(STDMETHODCALLTYPE* ExecuteFn)(ID3D12CommandQueue*, UINT, ID3D12CommandList* const*);

ExecuteFn g_oExecute = nullptr;
SRWLOCK g_queueLock = SRWLOCK_INIT;
ID3D12CommandQueue* g_lastQueue = nullptr; // última cola directa del juego (con AddRef)

void STDMETHODCALLTYPE hkExecute(ID3D12CommandQueue* q, UINT n, ID3D12CommandList* const* lists) {
  if (q && q != g_lastQueue) {
    D3D12_COMMAND_QUEUE_DESC d = q->GetDesc();
    if (d.Type == D3D12_COMMAND_LIST_TYPE_DIRECT) {
      AcquireSRWLockExclusive(&g_queueLock);
      if (g_lastQueue != q) {
        q->AddRef();
        if (g_lastQueue) g_lastQueue->Release();
        g_lastQueue = q;
      }
      ReleaseSRWLockExclusive(&g_queueLock);
    }
  }
  g_oExecute(q, n, lists);
}

const UINT kSlots = 3;

struct Renderer {
  ID3D12Device* dev = nullptr;
  ID3D12CommandQueue* queue = nullptr;
  ID3D12RootSignature* root = nullptr;
  ID3DBlob* vs = nullptr;
  ID3DBlob* ps = nullptr;
  DXGI_FORMAT psoFormat[4] = {};
  ID3D12PipelineState* pso[4] = {};
  ID3D12DescriptorHeap* srvHeap = nullptr;
  ID3D12DescriptorHeap* rtvHeap = nullptr;
  ID3D12CommandAllocator* alloc[kSlots] = {};
  UINT64 slotValue[kSlots] = {};
  UINT slot = 0;
  ID3D12GraphicsCommandList* list = nullptr;
  ID3D12Fence* fence = nullptr;
  HANDLE event = nullptr;
  UINT64 fenceValue = 0;

  ID3D12Resource* tex = nullptr;
  UINT texW = 0, texH = 0;
  D3D12_RESOURCE_STATES texState = D3D12_RESOURCE_STATE_COPY_DEST;
  bool texReady = false;
  ID3D12Resource* upload = nullptr;
  uint8_t* uploadPtr = nullptr;
  D3D12_PLACED_SUBRESOURCE_FOOTPRINT footprint = {};
  UINT64 uploadFence = 0; // la copia anterior tiene que haber terminado antes de reescribir
  bool uploadPending = false;

  uint32_t lastSeq = 0xFFFFFFFFu;
  uint32_t frameW = 0, frameH = 0;
  bool broken = false;

  void waitIdle() {
    if (fence && event && fence->GetCompletedValue() < fenceValue) {
      fence->SetEventOnCompletion(fenceValue, event);
      WaitForSingleObject(event, 1000);
    }
  }

  void releaseTexture() {
    if (upload && uploadPtr) upload->Unmap(0, nullptr);
    uploadPtr = nullptr;
    aurora_release(upload);
    aurora_release(tex);
    texW = texH = 0;
    texReady = false;
    uploadPending = false;
    texState = D3D12_RESOURCE_STATE_COPY_DEST;
  }

  void releaseAll() {
    waitIdle();
    releaseTexture();
    for (auto& p : pso) aurora_release(p);
    for (auto& f : psoFormat) f = DXGI_FORMAT_UNKNOWN;
    for (auto& a : alloc) aurora_release(a);
    for (auto& v : slotValue) v = 0;
    aurora_release(list);
    aurora_release(fence);
    if (event) { CloseHandle(event); event = nullptr; }
    aurora_release(srvHeap);
    aurora_release(rtvHeap);
    aurora_release(root);
    aurora_release(vs);
    aurora_release(ps);
    aurora_release(queue);
    aurora_release(dev);
    fenceValue = uploadFence = 0;
    slot = 0;
    lastSeq = 0xFFFFFFFFu;
    frameW = frameH = 0;
    broken = false;
  }
} R;

bool compileShaders() {
  HMODULE dc = LoadLibraryW(L"d3dcompiler_47.dll");
  D3DCompileFn compile = dc ? (D3DCompileFn)GetProcAddress(dc, "D3DCompile") : nullptr;
  if (!compile) return false;
  ID3DBlob* err = nullptr;
  HRESULT hr = compile(kAuroraShader, kAuroraShaderLen, "aurora", nullptr, nullptr, "vs_main", "vs_5_0", 0, 0, &R.vs, &err);
  aurora_release(err);
  if (FAILED(hr)) return false;
  hr = compile(kAuroraShader, kAuroraShaderLen, "aurora", nullptr, nullptr, "ps_main", "ps_5_0", 0, 0, &R.ps, &err);
  aurora_release(err);
  return SUCCEEDED(hr);
}

bool createResources(ID3D12Device* dev, ID3D12CommandQueue* queue) {
  R.releaseAll();
  R.dev = dev;
  dev->AddRef();
  R.queue = queue;
  queue->AddRef();
  if (!compileShaders()) return false;

  HMODULE d3d12 = GetModuleHandleW(L"d3d12.dll");
  SerializeFn serialize = d3d12 ? (SerializeFn)GetProcAddress(d3d12, "D3D12SerializeRootSignature") : nullptr;
  if (!serialize) return false;

  // raíz: tabla con la textura (t0) + 8 constantes (b0) + muestreador fijo (s0)
  D3D12_DESCRIPTOR_RANGE range = {};
  range.RangeType = D3D12_DESCRIPTOR_RANGE_TYPE_SRV;
  range.NumDescriptors = 1;
  range.OffsetInDescriptorsFromTableStart = D3D12_DESCRIPTOR_RANGE_OFFSET_APPEND;
  D3D12_ROOT_PARAMETER params[2] = {};
  params[0].ParameterType = D3D12_ROOT_PARAMETER_TYPE_DESCRIPTOR_TABLE;
  params[0].DescriptorTable.NumDescriptorRanges = 1;
  params[0].DescriptorTable.pDescriptorRanges = &range;
  params[0].ShaderVisibility = D3D12_SHADER_VISIBILITY_PIXEL;
  params[1].ParameterType = D3D12_ROOT_PARAMETER_TYPE_32BIT_CONSTANTS;
  params[1].Constants.ShaderRegister = 0;
  params[1].Constants.Num32BitValues = 8;
  params[1].ShaderVisibility = D3D12_SHADER_VISIBILITY_ALL;
  D3D12_STATIC_SAMPLER_DESC samp = {};
  samp.Filter = D3D12_FILTER_MIN_MAG_MIP_LINEAR;
  samp.AddressU = samp.AddressV = samp.AddressW = D3D12_TEXTURE_ADDRESS_MODE_CLAMP;
  samp.ComparisonFunc = D3D12_COMPARISON_FUNC_NEVER;
  samp.BorderColor = D3D12_STATIC_BORDER_COLOR_TRANSPARENT_BLACK;
  samp.MaxLOD = FLT_MAX;
  samp.ShaderVisibility = D3D12_SHADER_VISIBILITY_PIXEL;
  D3D12_ROOT_SIGNATURE_DESC rd = {};
  rd.NumParameters = 2;
  rd.pParameters = params;
  rd.NumStaticSamplers = 1;
  rd.pStaticSamplers = &samp;
  ID3DBlob *blob = nullptr, *err = nullptr;
  HRESULT hr = serialize(&rd, D3D_ROOT_SIGNATURE_VERSION_1, &blob, &err);
  aurora_release(err);
  if (FAILED(hr)) return false;
  hr = dev->CreateRootSignature(0, blob->GetBufferPointer(), blob->GetBufferSize(), __uuidof(ID3D12RootSignature), (void**)&R.root);
  blob->Release();
  if (FAILED(hr)) return false;

  D3D12_DESCRIPTOR_HEAP_DESC hd = {};
  hd.Type = D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV;
  hd.NumDescriptors = 1;
  hd.Flags = D3D12_DESCRIPTOR_HEAP_FLAG_SHADER_VISIBLE;
  if (FAILED(dev->CreateDescriptorHeap(&hd, __uuidof(ID3D12DescriptorHeap), (void**)&R.srvHeap))) return false;
  hd.Type = D3D12_DESCRIPTOR_HEAP_TYPE_RTV;
  hd.Flags = D3D12_DESCRIPTOR_HEAP_FLAG_NONE;
  if (FAILED(dev->CreateDescriptorHeap(&hd, __uuidof(ID3D12DescriptorHeap), (void**)&R.rtvHeap))) return false;

  for (auto& a : R.alloc)
    if (FAILED(dev->CreateCommandAllocator(D3D12_COMMAND_LIST_TYPE_DIRECT, __uuidof(ID3D12CommandAllocator), (void**)&a))) return false;
  if (FAILED(dev->CreateCommandList(0, D3D12_COMMAND_LIST_TYPE_DIRECT, R.alloc[0], nullptr, __uuidof(ID3D12GraphicsCommandList),
                                    (void**)&R.list)))
    return false;
  R.list->Close();
  if (FAILED(dev->CreateFence(0, D3D12_FENCE_FLAG_NONE, __uuidof(ID3D12Fence), (void**)&R.fence))) return false;
  R.event = CreateEventW(nullptr, FALSE, FALSE, nullptr);
  return R.event != nullptr;
}

ID3D12PipelineState* pipelineFor(DXGI_FORMAT fmt) {
  for (int i = 0; i < 4; i++)
    if (R.pso[i] && R.psoFormat[i] == fmt) return R.pso[i];
  int freeSlot = -1;
  for (int i = 0; i < 4 && freeSlot < 0; i++)
    if (!R.pso[i]) freeSlot = i;
  if (freeSlot < 0) { aurora_release(R.pso[3]); freeSlot = 3; }

  D3D12_GRAPHICS_PIPELINE_STATE_DESC d = {};
  d.pRootSignature = R.root;
  d.VS = { R.vs->GetBufferPointer(), R.vs->GetBufferSize() };
  d.PS = { R.ps->GetBufferPointer(), R.ps->GetBufferSize() };
  auto& bt = d.BlendState.RenderTarget[0];
  bt.BlendEnable = TRUE; // alfa premultiplicado (así lo da Chromium)
  bt.SrcBlend = D3D12_BLEND_ONE;
  bt.DestBlend = D3D12_BLEND_INV_SRC_ALPHA;
  bt.BlendOp = D3D12_BLEND_OP_ADD;
  bt.SrcBlendAlpha = D3D12_BLEND_ONE;
  bt.DestBlendAlpha = D3D12_BLEND_INV_SRC_ALPHA;
  bt.BlendOpAlpha = D3D12_BLEND_OP_ADD;
  bt.LogicOp = D3D12_LOGIC_OP_NOOP;
  bt.RenderTargetWriteMask = D3D12_COLOR_WRITE_ENABLE_ALL;
  d.SampleMask = 0xFFFFFFFFu;
  d.RasterizerState.FillMode = D3D12_FILL_MODE_SOLID;
  d.RasterizerState.CullMode = D3D12_CULL_MODE_NONE;
  d.RasterizerState.DepthClipEnable = TRUE;
  d.DepthStencilState.DepthEnable = FALSE;
  d.DepthStencilState.StencilEnable = FALSE;
  d.PrimitiveTopologyType = D3D12_PRIMITIVE_TOPOLOGY_TYPE_TRIANGLE;
  d.NumRenderTargets = 1;
  d.RTVFormats[0] = fmt;
  d.SampleDesc.Count = 1;
  if (FAILED(R.dev->CreateGraphicsPipelineState(&d, __uuidof(ID3D12PipelineState), (void**)&R.pso[freeSlot]))) return nullptr;
  R.psoFormat[freeSlot] = fmt;
  return R.pso[freeSlot];
}

// ---- subida del fotograma de la barra ----
int prepareTexture(void*, uint32_t w, uint32_t h) {
  // la copia anterior aún no ha terminado: se usará en la siguiente imagen
  if (R.fence->GetCompletedValue() < R.uploadFence) return 0;
  if (!R.tex || R.texW != w || R.texH != h) {
    R.waitIdle();
    R.releaseTexture();
    D3D12_HEAP_PROPERTIES hp = {};
    hp.Type = D3D12_HEAP_TYPE_DEFAULT;
    D3D12_RESOURCE_DESC td = {};
    td.Dimension = D3D12_RESOURCE_DIMENSION_TEXTURE2D;
    td.Width = w;
    td.Height = h;
    td.DepthOrArraySize = 1;
    td.MipLevels = 1;
    td.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    td.SampleDesc.Count = 1;
    td.Layout = D3D12_TEXTURE_LAYOUT_UNKNOWN;
    if (FAILED(R.dev->CreateCommittedResource(&hp, D3D12_HEAP_FLAG_NONE, &td, D3D12_RESOURCE_STATE_COPY_DEST, nullptr,
                                              __uuidof(ID3D12Resource), (void**)&R.tex)))
      return 0;
    R.texState = D3D12_RESOURCE_STATE_COPY_DEST;
    UINT64 total = 0;
    R.dev->GetCopyableFootprints(&td, 0, 1, 0, &R.footprint, nullptr, nullptr, &total);
    hp.Type = D3D12_HEAP_TYPE_UPLOAD;
    D3D12_RESOURCE_DESC bd = {};
    bd.Dimension = D3D12_RESOURCE_DIMENSION_BUFFER;
    bd.Width = total;
    bd.Height = 1;
    bd.DepthOrArraySize = 1;
    bd.MipLevels = 1;
    bd.Format = DXGI_FORMAT_UNKNOWN;
    bd.SampleDesc.Count = 1;
    bd.Layout = D3D12_TEXTURE_LAYOUT_ROW_MAJOR;
    if (FAILED(R.dev->CreateCommittedResource(&hp, D3D12_HEAP_FLAG_NONE, &bd, D3D12_RESOURCE_STATE_GENERIC_READ, nullptr,
                                              __uuidof(ID3D12Resource), (void**)&R.upload))) {
      R.releaseTexture();
      return 0;
    }
    D3D12_RANGE none = { 0, 0 };
    if (FAILED(R.upload->Map(0, &none, (void**)&R.uploadPtr))) { R.releaseTexture(); return 0; }
    D3D12_SHADER_RESOURCE_VIEW_DESC sd = {};
    sd.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    sd.ViewDimension = D3D12_SRV_DIMENSION_TEXTURE2D;
    sd.Shader4ComponentMapping = D3D12_DEFAULT_SHADER_4_COMPONENT_MAPPING;
    sd.Texture2D.MipLevels = 1;
    R.dev->CreateShaderResourceView(R.tex, &sd, R.srvHeap->GetCPUDescriptorHandleForHeapStart());
    R.texW = w;
    R.texH = h;
  }
  return 1;
}

void copyRow(void*, uint32_t row, const uint8_t* src, uint32_t bytes) {
  memcpy(R.uploadPtr + R.footprint.Offset + (size_t)row * R.footprint.Footprint.RowPitch, src, bytes);
}

void barrier(ID3D12GraphicsCommandList* l, ID3D12Resource* res, D3D12_RESOURCE_STATES from, D3D12_RESOURCE_STATES to) {
  D3D12_RESOURCE_BARRIER b = {};
  b.Type = D3D12_RESOURCE_BARRIER_TYPE_TRANSITION;
  b.Transition.pResource = res;
  b.Transition.Subresource = D3D12_RESOURCE_BARRIER_ALL_SUBRESOURCES;
  b.Transition.StateBefore = from;
  b.Transition.StateAfter = to;
  l->ResourceBarrier(1, &b);
}

// La cola con la que el juego presenta esta swapchain (con AddRef), o null.
ID3D12CommandQueue* queueFor(IUnknown* devUnk, ID3D12Device* dev, AuroraShm* s) {
  ID3D12CommandQueue* q = nullptr;
  if (devUnk && SUCCEEDED(devUnk->QueryInterface(__uuidof(ID3D12CommandQueue), (void**)&q)) && q) {
    aurora_add_hooks(s, AURORA_HOOK_Q_SWAPCHAIN);
    return q;
  }
  AcquireSRWLockShared(&g_queueLock);
  q = g_lastQueue;
  if (q) q->AddRef();
  ReleaseSRWLockShared(&g_queueLock);
  if (!q) return nullptr;
  ID3D12Device* qd = nullptr;
  bool same = SUCCEEDED(q->GetDevice(__uuidof(ID3D12Device), (void**)&qd)) && qd == dev;
  aurora_release(qd);
  if (!same) { q->Release(); return nullptr; }
  aurora_add_hooks(s, AURORA_HOOK_Q_EXEC);
  return q;
}

} // namespace

bool aurora_d3d12_draw(void* swapchain, AuroraShm* s) {
  IDXGISwapChain* sc = (IDXGISwapChain*)swapchain;
  if (!GetModuleHandleW(L"d3d12.dll")) return false;

  // la swapchain de DirectX 12 se crea con la cola de comandos como "dispositivo"
  IUnknown* unk = nullptr;
  if (FAILED(sc->GetDevice(__uuidof(IUnknown), (void**)&unk)) || !unk) return false;
  ID3D12Device* dev = nullptr;
  ID3D12CommandQueue* asQueue = nullptr;
  if (SUCCEEDED(unk->QueryInterface(__uuidof(ID3D12CommandQueue), (void**)&asQueue)) && asQueue) {
    asQueue->GetDevice(__uuidof(ID3D12Device), (void**)&dev);
    asQueue->Release();
  } else {
    unk->QueryInterface(__uuidof(ID3D12Device), (void**)&dev);
  }
  if (!dev) { unk->Release(); return false; }

  // ya sabemos que es DirectX 12: a partir de aquí siempre se devuelve true
  IDXGISwapChain3* sc3 = nullptr;
  ID3D12CommandQueue* q = nullptr;
  ID3D12Resource* bb = nullptr;
  do {
    if (FAILED(sc->QueryInterface(__uuidof(IDXGISwapChain3), (void**)&sc3)) || !sc3) break;
    UINT idx = sc3->GetCurrentBackBufferIndex();
    if (FAILED(sc->GetBuffer(idx, __uuidof(ID3D12Resource), (void**)&bb)) || !bb) break;
    D3D12_RESOURCE_DESC bd = bb->GetDesc();
    UINT bw = (UINT)bd.Width, bh = bd.Height;
    if (!aurora_target_ok(bw, bh)) break;
    q = queueFor(unk, dev, s);
    if (!q) { aurora_error(s, AURORA_ERR_D3D12_QUEUE); break; }
    aurora_heartbeat(s, AURORA_API_D3D12, bw, bh, (uint32_t)bd.Format);
    if (!aurora_visible(s)) break;

    if (dev != R.dev || q != R.queue) {
      if (!createResources(dev, q)) { R.broken = true; s->error = AURORA_ERR_SHADER; }
    }
    if (R.broken) break;

    // fotograma nuevo de la barra
    uint32_t fw = 0, fh = 0;
    if (aurora_read_frame(s, &R.lastSeq, &fw, &fh, prepareTexture, copyRow, nullptr)) {
      R.uploadPending = true;
      R.frameW = fw;
      R.frameH = fh;
    }
    if (!R.uploadPending && !R.texReady) break;

    bool linear = bd.Format == DXGI_FORMAT_R16G16B16A16_FLOAT;
    ID3D12PipelineState* pso = pipelineFor(bd.Format);
    if (!pso) { s->error = AURORA_ERR_SHADER; break; }

    // espera (poco) a que la GPU termine con la lista de comandos de este hueco
    UINT sl = R.slot;
    if (R.fence->GetCompletedValue() < R.slotValue[sl]) {
      R.fence->SetEventOnCompletion(R.slotValue[sl], R.event);
      if (WaitForSingleObject(R.event, 100) != WAIT_OBJECT_0) break;
    }
    if (FAILED(R.alloc[sl]->Reset()) || FAILED(R.list->Reset(R.alloc[sl], pso))) break;
    ID3D12GraphicsCommandList* l = R.list;
    bool uploaded = false;
    if (R.uploadPending) {
      if (R.texState != D3D12_RESOURCE_STATE_COPY_DEST) barrier(l, R.tex, R.texState, D3D12_RESOURCE_STATE_COPY_DEST);
      D3D12_TEXTURE_COPY_LOCATION dst = {};
      dst.pResource = R.tex;
      dst.Type = D3D12_TEXTURE_COPY_TYPE_SUBRESOURCE_INDEX;
      dst.SubresourceIndex = 0;
      D3D12_TEXTURE_COPY_LOCATION src = {};
      src.pResource = R.upload;
      src.Type = D3D12_TEXTURE_COPY_TYPE_PLACED_FOOTPRINT;
      src.PlacedFootprint = R.footprint;
      l->CopyTextureRegion(&dst, 0, 0, 0, &src, nullptr);
      barrier(l, R.tex, D3D12_RESOURCE_STATE_COPY_DEST, D3D12_RESOURCE_STATE_PIXEL_SHADER_RESOURCE);
      R.texState = D3D12_RESOURCE_STATE_PIXEL_SHADER_RESOURCE;
      R.uploadPending = false;
      R.texReady = true;
      uploaded = true;
    }

    barrier(l, bb, D3D12_RESOURCE_STATE_PRESENT, D3D12_RESOURCE_STATE_RENDER_TARGET);
    D3D12_RENDER_TARGET_VIEW_DESC rv = {};
    rv.Format = bd.Format;
    rv.ViewDimension = D3D12_RTV_DIMENSION_TEXTURE2D;
    D3D12_CPU_DESCRIPTOR_HANDLE rtv = R.rtvHeap->GetCPUDescriptorHandleForHeapStart();
    R.dev->CreateRenderTargetView(bb, &rv, rtv);
    l->OMSetRenderTargets(1, &rtv, FALSE, nullptr);
    D3D12_VIEWPORT vp = { 0, 0, (float)bw, (float)bh, 0, 1 };
    D3D12_RECT sr = { 0, 0, (LONG)bw, (LONG)bh };
    l->RSSetViewports(1, &vp);
    l->RSSetScissorRects(1, &sr);
    float pw = aurora_panel_width(bw, bh, R.frameW, R.frameH);
    float consts[8] = { -1.0f, 1.0f, -1.0f + 2.0f * pw / (float)bw, -1.0f, linear ? 1.0f : 0.0f, 0, 0, 0 };
    l->SetGraphicsRootSignature(R.root);
    ID3D12DescriptorHeap* heaps[] = { R.srvHeap };
    l->SetDescriptorHeaps(1, heaps);
    l->SetGraphicsRootDescriptorTable(0, R.srvHeap->GetGPUDescriptorHandleForHeapStart());
    l->SetGraphicsRoot32BitConstants(1, 8, consts, 0);
    l->IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP);
    l->DrawInstanced(4, 1, 0, 0);
    barrier(l, bb, D3D12_RESOURCE_STATE_RENDER_TARGET, D3D12_RESOURCE_STATE_PRESENT);
    if (FAILED(l->Close())) break;

    ID3D12CommandList* lists[] = { l };
    q->ExecuteCommandLists(1, lists);
    q->Signal(R.fence, ++R.fenceValue);
    R.slotValue[sl] = R.fenceValue;
    if (uploaded) R.uploadFence = R.fenceValue;
    R.slot = (sl + 1) % kSlots;
    s->drawnSeq = R.lastSeq;
    s->error = AURORA_ERR_NONE;
  } while (false);

  aurora_release(bb);
  aurora_release(q);
  aurora_release(sc3);
  dev->Release();
  unk->Release();
  return true;
}

// Crea un dispositivo de DirectX 12 de prueba para saber dónde están
// ExecuteCommandLists y el Present de las swapchains de DirectX 12.
bool aurora_d3d12_install(AuroraShm* s, void** present, void** present1) {
  HMODULE d3d12 = GetModuleHandleW(L"d3d12.dll");
  HMODULE dxgi = LoadLibraryW(L"dxgi.dll");
  if (!d3d12 || !dxgi) return false;
  CreateDeviceFn create = (CreateDeviceFn)GetProcAddress(d3d12, "D3D12CreateDevice");
  CreateFactoryFn factoryFn = (CreateFactoryFn)GetProcAddress(dxgi, "CreateDXGIFactory1");
  if (!create || !factoryFn) return true; // no hay nada que hacer

  IDXGIFactory4* factory = nullptr;
  factoryFn(__uuidof(IDXGIFactory4), (void**)&factory);
  ID3D12Device* dev = nullptr;
  if (FAILED(create(nullptr, D3D_FEATURE_LEVEL_11_0, __uuidof(ID3D12Device), (void**)&dev)) && factory) {
    IDXGIAdapter* warp = nullptr;
    if (SUCCEEDED(factory->EnumWarpAdapter(__uuidof(IDXGIAdapter), (void**)&warp)) && warp) {
      create(warp, D3D_FEATURE_LEVEL_11_0, __uuidof(ID3D12Device), (void**)&dev);
      warp->Release();
    }
  }
  if (!dev) {
    aurora_release(factory);
    aurora_error(s, AURORA_ERR_DUMMY_DEVICE);
    return false;
  }

  D3D12_COMMAND_QUEUE_DESC qd = {};
  qd.Type = D3D12_COMMAND_LIST_TYPE_DIRECT;
  ID3D12CommandQueue* q = nullptr;
  if (SUCCEEDED(dev->CreateCommandQueue(&qd, __uuidof(ID3D12CommandQueue), (void**)&q)) && q) {
    void* exec = (*(void***)q)[10];
    if (aurora_hook(exec, (void*)&hkExecute, (void**)&g_oExecute)) aurora_add_hooks(s, AURORA_HOOK_D3D12_EXEC);

    IDXGIFactory2* f2 = nullptr;
    HWND hwnd = factory ? aurora_probe_window() : nullptr;
    if (hwnd && SUCCEEDED(factory->QueryInterface(__uuidof(IDXGIFactory2), (void**)&f2)) && f2) {
      DXGI_SWAP_CHAIN_DESC1 sd = {};
      sd.Width = 64;
      sd.Height = 64;
      sd.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
      sd.SampleDesc.Count = 1;
      sd.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT;
      sd.BufferCount = 2;
      sd.SwapEffect = DXGI_SWAP_EFFECT_FLIP_DISCARD;
      IDXGISwapChain1* sc = nullptr;
      if (SUCCEEDED(f2->CreateSwapChainForHwnd(q, hwnd, &sd, nullptr, nullptr, &sc)) && sc) {
        void** vt = *(void***)sc;
        *present = vt[8];
        *present1 = vt[22];
        sc->Release();
      }
      f2->Release();
    }
    aurora_probe_window_destroy(hwnd);
    q->Release();
  }
  dev->Release();
  aurora_release(factory);
  return true;
}
