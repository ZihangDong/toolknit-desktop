#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <initguid.h>
#include <fwpmu.h>
#include <cstdio>

int wmain(int argc, wchar_t** argv) {
    if (argc != 3) return 2;
    IN_ADDR address{};
    if (InetPtonW(AF_INET, argv[1], &address) != 1) return 2;
    FWPM_SESSION0 session{};
    session.flags = FWPM_SESSION_FLAG_DYNAMIC;
    HANDLE engine = nullptr;
    DWORD result = FwpmEngineOpen0(nullptr, RPC_C_AUTHN_WINNT, nullptr, &session, &engine);
    if (result != ERROR_SUCCESS) {
        std::printf("WFP open error %lu\n", result);
        return 1;
    }
    FWPM_FILTER_CONDITION0 conditions[3]{};
    conditions[0].fieldKey = FWPM_CONDITION_IP_REMOTE_ADDRESS;
    conditions[0].conditionValue.type = FWP_UINT32;
    conditions[0].conditionValue.uint32 = ntohl(address.S_un.S_addr);
    conditions[1].fieldKey = FWPM_CONDITION_IP_REMOTE_PORT;
    conditions[1].conditionValue.type = FWP_UINT16;
    conditions[1].conditionValue.uint16 = 445;
    conditions[2].fieldKey = FWPM_CONDITION_IP_PROTOCOL;
    conditions[2].conditionValue.type = FWP_UINT8;
    conditions[2].conditionValue.uint8 = IPPROTO_TCP;
    FWPM_FILTER0 filter{};
    filter.displayData.name = const_cast<wchar_t*>(L"ToolKnit scoped SMB acceptance test");
    filter.subLayerKey = FWPM_SUBLAYER_UNIVERSAL;
    filter.layerKey = FWPM_LAYER_OUTBOUND_TRANSPORT_V4;
    filter.action.type = FWP_ACTION_BLOCK;
    filter.weight.type = FWP_UINT8;
    filter.weight.uint8 = 15;
    filter.numFilterConditions = ARRAYSIZE(conditions);
    filter.filterCondition = conditions;
    result = FwpmFilterAdd0(engine, &filter, nullptr, nullptr);
    if (result == ERROR_SUCCESS) {
        filter.layerKey = FWPM_LAYER_INBOUND_TRANSPORT_V4;
        result = FwpmFilterAdd0(engine, &filter, nullptr, nullptr);
    }
    if (result == ERROR_SUCCESS) {
        std::puts("Temporary TCP 445 filters installed");
        std::fflush(stdout);
        const auto until = GetTickCount64() + 80000;
        while (GetTickCount64() < until && GetFileAttributesW(argv[2]) == INVALID_FILE_ATTRIBUTES) Sleep(100);
    } else {
        std::printf("WFP filter error %lu\n", result);
    }
    FwpmEngineClose0(engine);
    return result == ERROR_SUCCESS ? 0 : 1;
}
