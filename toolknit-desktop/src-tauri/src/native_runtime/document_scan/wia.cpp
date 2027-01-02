#define NOMINMAX
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <wia.h>
#include <wrl/client.h>
#include <wrl/implements.h>
#include <algorithm>
#include <string>
#include <vector>

using namespace Microsoft::WRL;
namespace {
struct Apartment {
    HRESULT status = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    ~Apartment() { if (SUCCEEDED(status)) CoUninitialize(); }
};
struct Value : PROPVARIANT {
    Value() { PropVariantInit(this); }
    ~Value() { PropVariantClear(this); }
};
PROPSPEC spec(PROPID id) {
    PROPSPEC s{};
    s.ulKind = PRSPEC_PROPID;
    s.propid = id;
    return s;
}
using Props = IWiaPropertyStorage;
std::wstring text(Props* p, PROPID id) {
    Value v;
    auto s = spec(id);
    p->ReadMultiple(1, &s, &v);
    return v.vt == VT_BSTR && v.bstrVal ? v.bstrVal : L"";
}
LONG number(Props* p, PROPID id, LONG fallback = -1) {
    Value v;
    auto s = spec(id);
    p->ReadMultiple(1, &s, &v);
    return v.vt == VT_I4 ? v.lVal : fallback;
}
bool supports(Props* p, PROPID id, LONG n) {
    Value v;
    auto s = spec(id);
    ULONG flags = 0;
    if (SUCCEEDED(p->GetPropertyAttributes(1, &s, &flags, &v)) &&
        (flags & WIA_PROP_WRITE) && v.vt == (VT_VECTOR | VT_I4) && v.cal.pElems) {
        const LONG* a = v.cal.pElems;
        const auto count = v.cal.cElems;
        if ((flags & WIA_PROP_LIST) && count >= WIA_LIST_VALUES)
            return std::find(a + WIA_LIST_VALUES, a + count, n) != a + count;
        if ((flags & WIA_PROP_RANGE) && count >= WIA_RANGE_NUM_ELEMS)
            return n >= a[WIA_RANGE_MIN] && n <= a[WIA_RANGE_MAX] &&
                (a[WIA_RANGE_STEP] <= 1 || (n - a[WIA_RANGE_MIN]) % a[WIA_RANGE_STEP] == 0);
        if ((flags & WIA_PROP_FLAG) && count >= WIA_FLAG_NUM_ELEMS)
            return (a[WIA_FLAG_VALUES] & n) == n;
    }
    return number(p, id) == n;
}
HRESULT set(Props* p, PROPID id, LONG n) {
    if (number(p, id) == n) return S_OK;
    auto s = spec(id);
    Value v;
    v.vt = VT_I4;
    v.lVal = n;
    return p->WriteMultiple(1, &s, &v, WIA_IPA_FIRST);
}
#define CHECK(expr) do { const HRESULT result = (expr); if (FAILED(result)) return result; } while (0)

using Device = void (*)(void*, const wchar_t*, const wchar_t*, const wchar_t*);
using Options = void (*)(void*, LONG, LONG, const LONG*, size_t, const LONG*, size_t, const LONG*, size_t);
using Page = int (*)(void*, const BYTE*, size_t);
struct Request { LONG feeder, duplex, dpi, color, paper, limit; };

// A WIA stream represents one side. Publish only completed streams so a jam
// cannot turn a truncated BMP into a page or drop earlier sides.
class Sink final : public RuntimeClass<RuntimeClassFlags<ClassicCom>, IWiaTransferCallback> {
    ComPtr<IStream> stream;
public:
    void* context = nullptr;
    Page page = nullptr;
    LONG count = 0, limit = 0;
    STDMETHOD(GetNextStream)(LONG, BSTR, BSTR, IStream** out) override {
        *out = nullptr;
        if (count >= limit || !page(context, nullptr, 0)) return S_FALSE;
        CHECK(CreateStreamOnHGlobal(nullptr, TRUE, stream.ReleaseAndGetAddressOf()));
        return stream.CopyTo(out);
    }
    STDMETHOD(TransferCallback)(LONG, WiaTransferParams* info) override {
        if (info->lMessage == WIA_TRANSFER_MSG_DEVICE_STATUS && FAILED(info->hrErrorStatus))
            return info->hrErrorStatus;
        if (info->lMessage == WIA_TRANSFER_MSG_END_OF_STREAM && stream) {
            if (FAILED(info->hrErrorStatus)) return info->hrErrorStatus;
            STATSTG stat{};
            HGLOBAL buffer;
            CHECK(stream->Stat(&stat, STATFLAG_NONAME));
            if (!stat.cbSize.QuadPart || stat.cbSize.QuadPart > 128ull * 1024 * 1024) return E_OUTOFMEMORY;
            CHECK(GetHGlobalFromStream(stream.Get(), &buffer));
            auto data = static_cast<const BYTE*>(GlobalLock(buffer));
            if (!data) return E_OUTOFMEMORY;
            const int ok = page(context, data, stat.cbSize.LowPart);
            GlobalUnlock(buffer);
            stream.Reset();
            if (!ok) return S_FALSE;
            ++count;
        }
        return page(context, nullptr, 0) ? S_OK : S_FALSE;
    }
};
HRESULT download(IWiaItem2* item, Props* p, const Request& r, void* ctx, Page page) {
    if (r.feeder) {
        LONG flags = number(p, WIA_IPS_DOCUMENT_HANDLING_SELECT, 0);
        if (r.duplex || (flags & DUPLEX))
            CHECK(set(p, WIA_IPS_DOCUMENT_HANDLING_SELECT, r.duplex ? DUPLEX : FRONT_ONLY));
        if (number(p, WIA_IPS_PAGES) >= 0)
        {
            // WIA uses zero for the entire feeder. Some drivers only permit
            // finite counts, in which case use the remaining batch capacity.
            LONG count = r.limit == 1 ? 1 : 0;
            if (!supports(p, WIA_IPS_PAGES, count) && supports(p, WIA_IPS_PAGES, r.limit))
                count = r.limit;
            CHECK(set(p, WIA_IPS_PAGES, count));
        }
    }
    if (r.color >= 0) CHECK(set(p, WIA_IPA_DATATYPE, r.color));
    CHECK(set(p, WIA_IPS_XRES, r.dpi));
    CHECK(set(p, WIA_IPS_YRES, r.dpi));
    if (r.paper >= 0) CHECK(set(p, WIA_IPS_PAGE_SIZE, r.paper));
    auto s = spec(WIA_IPA_FORMAT);
    PROPVARIANT format{};
    format.vt = VT_CLSID;
    GUID bmp = WiaImgFmt_BMP;
    format.puuid = &bmp;
    Value current;
    if (FAILED(p->ReadMultiple(1, &s, &current)) || current.vt != VT_CLSID ||
        !current.puuid || *current.puuid != bmp)
        CHECK(p->WriteMultiple(1, &s, &format, WIA_IPA_FIRST));
    if (!page(ctx, nullptr, 0)) return S_FALSE;
    ComPtr<IWiaTransfer> transfer;
    CHECK(item->QueryInterface(IID_PPV_ARGS(&transfer)));
    auto sink = Make<Sink>();
    if (!sink) return E_OUTOFMEMORY;
    sink->context = ctx;
    sink->page = page;
    sink->limit = r.limit;
    HRESULT hr = transfer->Download(0, sink.Get());
    if (sink->count && (hr == WIA_ERROR_PAPER_EMPTY || (hr == S_FALSE && sink->count == r.limit)))
        return S_OK;
    return hr;
}
}

// All pointers are borrowed for this synchronous call. No COM object escapes
// its worker apartment. A null ID enumerates, a null request probes sources.
extern "C" HRESULT tk_wia(void* ctx, const wchar_t* id, const Request* request,
                          Device device, Options options, Page page) noexcept try {
    Apartment apartment;
    CHECK(apartment.status);
    ComPtr<IWiaDevMgr2> manager;
    CHECK(CoCreateInstance(CLSID_WiaDevMgr2, nullptr, CLSCTX_LOCAL_SERVER, IID_PPV_ARGS(&manager)));
    if (!id) {
        ComPtr<IEnumWIA_DEV_INFO> devices;
        CHECK(manager->EnumDeviceInfo(WIA_DEVINFO_ENUM_ALL, &devices));
        for (;;) {
            ComPtr<Props> p;
            ULONG fetched = 0;
            CHECK(devices->Next(1, &p, &fetched));
            if (!fetched) break;
            if (HIWORD(number(p.Get(), WIA_DIP_DEV_TYPE)) != 1) continue; // StiDeviceTypeScanner
            auto key = text(p.Get(), WIA_DIP_DEV_ID);
            auto name = text(p.Get(), WIA_DIP_DEV_NAME);
            if (name.empty()) name = text(p.Get(), WIA_DIP_DEV_DESC);
            auto port = text(p.Get(), WIA_DIP_PORT_NAME) + L" " + text(p.Get(), WIA_DIP_PNP_ID);
            if (!text(p.Get(), WIA_DIP_REMOTE_DEV_ID).empty()) port += L" network";
            if (!key.empty()) device(ctx, key.c_str(), name.empty() ? key.c_str() : name.c_str(), port.c_str());
        }
        return S_OK;
    }
    ComPtr<IWiaItem2> root;
    BSTR key = SysAllocString(id);
    if (!key) return E_OUTOFMEMORY;
    HRESULT connected = manager->CreateDevice(0, key, &root);
    SysFreeString(key);
    CHECK(connected);
    ComPtr<IEnumWiaItem2> items;
    CHECK(root->EnumChildItems(nullptr, &items));
    for (;;) {
        ComPtr<IWiaItem2> item;
        ULONG fetched = 0;
        CHECK(items->Next(1, &item, &fetched));
        if (!fetched) break;
        GUID category{};
        if (FAILED(item->GetItemCategory(&category))) continue;
        bool feeder = category == WIA_CATEGORY_FEEDER;
        if (!feeder && category != WIA_CATEGORY_FLATBED) continue;
        ComPtr<Props> props;
        CHECK(item.As(&props));
        auto p = props.Get();
        if (request) {
            if (feeder == request->feeder) return download(item.Get(), p, *request, ctx, page);
            continue;
        }
        std::vector<LONG> dpi, colors, paper;
        for (LONG n : {300L, 200L, 150L, 100L, 75L, 400L, 600L, number(p, WIA_IPS_XRES)})
            if (n > 0 && n <= 600 && supports(p, WIA_IPS_XRES, n) && supports(p, WIA_IPS_YRES, n) &&
                std::find(dpi.begin(), dpi.end(), n) == dpi.end()) dpi.push_back(n);
        for (LONG n : {WIA_DATA_COLOR, WIA_DATA_GRAYSCALE, WIA_DATA_THRESHOLD, WIA_DATA_AUTO})
            if (supports(p, WIA_IPA_DATATYPE, n)) colors.push_back(n);
        for (LONG n : {WIA_PAGE_A4, WIA_PAGE_LETTER, WIA_PAGE_ISO_A5, WIA_PAGE_ISO_A3, WIA_PAGE_USLEGAL, WIA_PAGE_AUTO})
            if (supports(p, WIA_IPS_PAGE_SIZE, n)) paper.push_back(n);
        if (paper.empty()) paper.push_back(-1);
        if (colors.empty()) colors.push_back(-1);
        if (!dpi.empty()) options(ctx, feeder, feeder && supports(p, WIA_IPS_DOCUMENT_HANDLING_SELECT, DUPLEX),
            dpi.data(), dpi.size(), colors.data(), colors.size(), paper.data(), paper.size());
    }
    return request ? WIA_ERROR_OFFLINE : S_OK;
} catch (...) { return E_FAIL; }
