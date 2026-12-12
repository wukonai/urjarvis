// Fallback directory promotion when transient AV/indexer handles block whole-directory MoveFileExW.
#pragma once
#include <windows.h>
#include <restartmanager.h>
#include <string>
#include <vector>

namespace directory_promote {

struct Entry {
    std::wstring name;
    bool isDir = false;
    bool isReparse = false;
};

inline bool IsTransientLockError(DWORD error) {
    return error == ERROR_ACCESS_DENIED || error == ERROR_SHARING_VIOLATION || error == ERROR_LOCK_VIOLATION;
}

inline std::wstring StripTrailingSeparators(std::wstring path) {
    while (path.size() > 3 && (path.back() == L'\\' || path.back() == L'/')) {
        path.pop_back();
    }
    return path;
}

inline std::wstring ToExtendedPath(LPCWSTR rawPath) {
    std::wstring path = StripTrailingSeparators(rawPath ? std::wstring(rawPath) : std::wstring());
    if (path.empty()) return path;
    if (path.rfind(L"\\\\?\\", 0) == 0 || path.rfind(L"\\\\.\\", 0) == 0) return path;
    if (path.rfind(L"\\\\", 0) == 0) return L"\\\\?\\UNC\\" + path.substr(2);
    return L"\\\\?\\" + path;
}

inline std::wstring StripExtendedPrefix(const std::wstring& path) {
    if (path.rfind(L"\\\\?\\UNC\\", 0) == 0) return L"\\\\" + path.substr(8);
    if (path.rfind(L"\\\\?\\", 0) == 0) return path.substr(4);
    return path;
}

inline void AppendLog(LPCWSTR logPath, const std::wstring& line) {
    if (!logPath || !*logPath) return;
    HANDLE file = CreateFileW(logPath, FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr,
        OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (file == INVALID_HANDLE_VALUE) return;
    const std::wstring full = line + L"\r\n";
    const int needed = WideCharToMultiByte(CP_UTF8, 0, full.data(), static_cast<int>(full.size()), nullptr, 0, nullptr, nullptr);
    if (needed > 0) {
        std::string utf8(static_cast<size_t>(needed), '\0');
        WideCharToMultiByte(CP_UTF8, 0, full.data(), static_cast<int>(full.size()), &utf8[0], needed, nullptr, nullptr);
        DWORD written = 0;
        WriteFile(file, utf8.data(), static_cast<DWORD>(utf8.size()), &written, nullptr);
    }
    CloseHandle(file);
}

inline std::wstring DescribeLockingProcesses(const std::wstring& extendedPath) {
    HMODULE rstrtmgr = LoadLibraryW(L"rstrtmgr.dll");
    if (!rstrtmgr) return L"";
    using RmStartSessionFn = DWORD(WINAPI*)(DWORD*, DWORD, WCHAR[]);
    using RmRegisterResourcesFn = DWORD(WINAPI*)(DWORD, UINT, LPCWSTR[], UINT, RM_UNIQUE_PROCESS[], UINT, LPCWSTR[]);
    using RmGetListFn = DWORD(WINAPI*)(DWORD, UINT*, UINT*, RM_PROCESS_INFO[], LPDWORD);
    using RmEndSessionFn = DWORD(WINAPI*)(DWORD);
    auto startSession = reinterpret_cast<RmStartSessionFn>(GetProcAddress(rstrtmgr, "RmStartSession"));
    auto registerResources = reinterpret_cast<RmRegisterResourcesFn>(GetProcAddress(rstrtmgr, "RmRegisterResources"));
    auto getList = reinterpret_cast<RmGetListFn>(GetProcAddress(rstrtmgr, "RmGetList"));
    auto endSession = reinterpret_cast<RmEndSessionFn>(GetProcAddress(rstrtmgr, "RmEndSession"));
    if (!startSession || !registerResources || !getList || !endSession) {
        FreeLibrary(rstrtmgr);
        return L"";
    }
    DWORD session = 0;
    WCHAR sessionKey[CCH_RM_SESSION_KEY + 1] = {};
    std::wstring summary;
    if (startSession(&session, 0, sessionKey) == ERROR_SUCCESS) {
        const std::wstring plainPath = StripExtendedPrefix(extendedPath);
        LPCWSTR files[] = {plainPath.c_str()};
        if (registerResources(session, 1, files, 0, nullptr, 0, nullptr) == ERROR_SUCCESS) {
            UINT needed = 0;
            UINT count = 0;
            DWORD rebootReasons = RmRebootReasonNone;
            DWORD listErr = getList(session, &needed, &count, nullptr, &rebootReasons);
            if (listErr == ERROR_MORE_DATA && needed > 0) {
                std::vector<RM_PROCESS_INFO> infos(needed);
                count = needed;
                listErr = getList(session, &needed, &count, infos.data(), &rebootReasons);
                if (listErr == ERROR_SUCCESS && count > 0) {
                    summary = L" (locked by ";
                    for (UINT i = 0; i < count; ++i) {
                        if (i > 0) summary += L", ";
                        summary += infos[i].strAppName;
                        summary += L"[" + std::to_wstring(infos[i].Process.dwProcessId) + L"]";
                    }
                    summary += L")";
                }
            }
        }
        endSession(session);
    }
    FreeLibrary(rstrtmgr);
    return summary;
}

inline DWORD MoveFileWithRetry(const std::wstring& src, const std::wstring& dst) {
    DWORD lastErr = ERROR_SUCCESS;
    for (int attempt = 1; attempt <= 5; ++attempt) {
        if (MoveFileExW(src.c_str(), dst.c_str(), 0)) return ERROR_SUCCESS;
        lastErr = GetLastError();
        if (!IsTransientLockError(lastErr) || attempt == 5) break;
        Sleep(static_cast<DWORD>(attempt) * 50);
    }
    return lastErr;
}

inline DWORD CopyFileWithRetry(const std::wstring& src, const std::wstring& dst) {
    DWORD lastErr = ERROR_SUCCESS;
    for (int attempt = 1; attempt <= 10; ++attempt) {
        if (CopyFileW(src.c_str(), dst.c_str(), FALSE)) return ERROR_SUCCESS;
        lastErr = GetLastError();
        if (!IsTransientLockError(lastErr) || attempt == 10) break;
        Sleep(static_cast<DWORD>(attempt) * 100);
    }
    return lastErr;
}

inline DWORD IsEmptyDirectory(const std::wstring& dirExt, bool& empty) {
    empty = false;
    const DWORD attrs = GetFileAttributesW(dirExt.c_str());
    if (attrs == INVALID_FILE_ATTRIBUTES) return GetLastError();
    if (!(attrs & FILE_ATTRIBUTE_DIRECTORY) || (attrs & FILE_ATTRIBUTE_REPARSE_POINT)) {
        return ERROR_ALREADY_EXISTS;
    }
    WIN32_FIND_DATAW entry = {};
    HANDLE search = FindFirstFileW((dirExt + L"\\*").c_str(), &entry);
    if (search == INVALID_HANDLE_VALUE) {
        const DWORD err = GetLastError();
        if (err == ERROR_FILE_NOT_FOUND) {
            empty = true;
            return ERROR_SUCCESS;
        }
        return err;
    }
    bool foundChild = false;
    do {
        if (wcscmp(entry.cFileName, L".") != 0 && wcscmp(entry.cFileName, L"..") != 0) {
            foundChild = true;
            break;
        }
    } while (FindNextFileW(search, &entry));
    const DWORD findErr = foundChild ? ERROR_SUCCESS : GetLastError();
    FindClose(search);
    if (!foundChild && findErr == ERROR_NO_MORE_FILES) {
        empty = true;
        return ERROR_SUCCESS;
    }
    return foundChild ? ERROR_ALREADY_EXISTS : findErr;
}

inline DWORD CreateDirectoryWithRetry(const std::wstring& dstExt, LPCWSTR logPath) {
    DWORD lastErr = ERROR_SUCCESS;
    for (int attempt = 1; attempt <= 10; ++attempt) {
        if (CreateDirectoryW(dstExt.c_str(), nullptr)) return ERROR_SUCCESS;
        lastErr = GetLastError();
        if (lastErr == ERROR_ALREADY_EXISTS) {
            bool empty = false;
            const DWORD checkErr = IsEmptyDirectory(dstExt, empty);
            if (checkErr == ERROR_SUCCESS && empty) {
                AppendLog(logPath, L"promote-fallback: reusing pre-existing empty destination directory");
                return ERROR_SUCCESS;
            }
            return checkErr == ERROR_SUCCESS ? ERROR_ALREADY_EXISTS : checkErr;
        }
        if (!IsTransientLockError(lastErr) || attempt == 10) break;
        Sleep(static_cast<DWORD>(attempt) * 200);
    }
    return lastErr;
}

inline void RemoveTreeBestEffort(const std::wstring& extPath) {
    const DWORD attrs = GetFileAttributesW(extPath.c_str());
    if (attrs == INVALID_FILE_ATTRIBUTES) return;
    if ((attrs & FILE_ATTRIBUTE_DIRECTORY) && !(attrs & FILE_ATTRIBUTE_REPARSE_POINT)) {
        std::vector<Entry> children;
        WIN32_FIND_DATAW entry = {};
        HANDLE search = FindFirstFileW((extPath + L"\\*").c_str(), &entry);
        if (search != INVALID_HANDLE_VALUE) {
            do {
                if (wcscmp(entry.cFileName, L".") == 0 || wcscmp(entry.cFileName, L"..") == 0) continue;
                children.push_back(Entry{
                    entry.cFileName,
                    (entry.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0,
                    (entry.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0,
                });
            } while (FindNextFileW(search, &entry));
            FindClose(search);
        }
        for (const Entry& child : children) {
            RemoveTreeBestEffort(extPath + L"\\" + child.name);
        }
    }
    if (attrs & FILE_ATTRIBUTE_READONLY) {
        SetFileAttributesW(extPath.c_str(), FILE_ATTRIBUTE_NORMAL);
    }
    if (attrs & FILE_ATTRIBUTE_DIRECTORY) {
        RemoveDirectoryW(extPath.c_str());
    } else {
        DeleteFileW(extPath.c_str());
    }
}

inline DWORD MoveDirectoryContents(const std::wstring& srcDir, const std::wstring& dstDir, LPCWSTR logPath, bool& anyLeftover) {
    std::vector<Entry> entries;
    WIN32_FIND_DATAW findData = {};
    HANDLE search = FindFirstFileW((srcDir + L"\\*").c_str(), &findData);
    if (search == INVALID_HANDLE_VALUE) {
        const DWORD err = GetLastError();
        if (err == ERROR_FILE_NOT_FOUND) return ERROR_SUCCESS;
        AppendLog(logPath, L"promote-fallback: FindFirstFileW failed (Windows error: " + std::to_wstring(err) + L")");
        return err;
    }
    do {
        if (wcscmp(findData.cFileName, L".") == 0 || wcscmp(findData.cFileName, L"..") == 0) continue;
        entries.push_back(Entry{
            findData.cFileName,
            (findData.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0,
            (findData.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0,
        });
    } while (FindNextFileW(search, &findData));
    const DWORD findErr = GetLastError();
    FindClose(search);
    if (findErr != ERROR_NO_MORE_FILES) {
        AppendLog(logPath, L"promote-fallback: FindNextFileW failed (Windows error: " + std::to_wstring(findErr) + L")");
        return findErr;
    }

    for (const Entry& entry : entries) {
        const std::wstring childSrc = srcDir + L"\\" + entry.name;
        const std::wstring childDst = dstDir + L"\\" + entry.name;
        if (entry.isReparse) {
            const DWORD err = MoveFileWithRetry(childSrc, childDst);
            if (err != ERROR_SUCCESS) {
                AppendLog(logPath, L"promote-fallback: reparse move failed for " + entry.name
                    + L" (Windows error: " + std::to_wstring(err) + L")");
                return err;
            }
            continue;
        }
        if (entry.isDir) {
            if (MoveFileExW(childSrc.c_str(), childDst.c_str(), 0)) continue;
            const DWORD dirErr = GetLastError();
            if (!IsTransientLockError(dirErr)) {
                AppendLog(logPath, L"promote-fallback: directory move failed for " + entry.name
                    + L" (Windows error: " + std::to_wstring(dirErr) + L")");
                return dirErr;
            }
            if (!CreateDirectoryW(childDst.c_str(), nullptr)) {
                const DWORD mkdirErr = GetLastError();
                if (mkdirErr != ERROR_ALREADY_EXISTS) {
                    AppendLog(logPath, L"promote-fallback: CreateDirectoryW failed for " + entry.name
                        + L" (Windows error: " + std::to_wstring(mkdirErr) + L")");
                    return mkdirErr;
                }
            }
            const DWORD childErr = MoveDirectoryContents(childSrc, childDst, logPath, anyLeftover);
            if (childErr != ERROR_SUCCESS) return childErr;
            if (!RemoveDirectoryW(childSrc.c_str())) {
                anyLeftover = true;
            }
            continue;
        }

        const DWORD moveErr = MoveFileWithRetry(childSrc, childDst);
        if (moveErr == ERROR_SUCCESS) continue;
        if (!IsTransientLockError(moveErr)) {
            AppendLog(logPath, L"promote-fallback: file move failed for " + entry.name
                + L" (Windows error: " + std::to_wstring(moveErr) + L")");
            return moveErr;
        }
        const std::wstring locker = DescribeLockingProcesses(childSrc);
        AppendLog(logPath, L"promote-file-copy: " + entry.name + L" locked (Windows error: "
            + std::to_wstring(moveErr) + L")" + locker);
        const DWORD copyErr = CopyFileWithRetry(childSrc, childDst);
        if (copyErr != ERROR_SUCCESS) {
            AppendLog(logPath, L"promote-file-copy: copy failed for " + entry.name
                + L" (Windows error: " + std::to_wstring(copyErr) + L")" + DescribeLockingProcesses(childSrc));
            return copyErr;
        }
        if (!DeleteFileW(childSrc.c_str())) {
            anyLeftover = true;
        }
    }
    return ERROR_SUCCESS;
}

inline DWORD Promote(LPCWSTR source, LPCWSTR destination, LPCWSTR logPath) {
    if (!source || !*source || !destination || !*destination) return ERROR_INVALID_PARAMETER;
    const std::wstring srcExt = ToExtendedPath(source);
    const std::wstring dstExt = ToExtendedPath(destination);
    if (MoveFileExW(srcExt.c_str(), dstExt.c_str(), 0)) return ERROR_SUCCESS;
    const DWORD initialErr = GetLastError();
    if (!IsTransientLockError(initialErr)) {
        AppendLog(logPath, L"promote-fallback: MoveFileExW failed (Windows error: " + std::to_wstring(initialErr) + L")");
        return initialErr;
    }
    AppendLog(logPath, L"promote-fallback: whole-directory MoveFileExW failed (Windows error: "
        + std::to_wstring(initialErr) + L"); promoting entries individually");
    const DWORD mkdirErr = CreateDirectoryWithRetry(dstExt, logPath);
    if (mkdirErr != ERROR_SUCCESS) {
        AppendLog(logPath, L"promote-fallback: CreateDirectoryW failed for destination (Windows error: "
            + std::to_wstring(mkdirErr) + L")");
        return mkdirErr;
    }
    bool anyLeftover = false;
    const DWORD err = MoveDirectoryContents(srcExt, dstExt, logPath, anyLeftover);
    if (err != ERROR_SUCCESS) {
        AppendLog(logPath, L"promote-fallback: failed (Windows error: " + std::to_wstring(err)
            + L"); cleaning partial destination");
        RemoveTreeBestEffort(dstExt);
        return err;
    }
    for (int attempt = 0; attempt < 6; ++attempt) {
        RemoveTreeBestEffort(srcExt);
        if (GetFileAttributesW(srcExt.c_str()) == INVALID_FILE_ATTRIBUTES) break;
        if (anyLeftover && attempt < 5) Sleep(250);
    }
    if (GetFileAttributesW(srcExt.c_str()) != INVALID_FILE_ATTRIBUTES) {
        AppendLog(logPath, L"promote-fallback: completed with deferred staging cleanup");
    }
    return ERROR_SUCCESS;
}

}  // namespace directory_promote
