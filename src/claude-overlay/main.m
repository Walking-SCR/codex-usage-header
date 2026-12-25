//
// Claude Quota Overlay - Native macOS Companion Window
// Automatically anchors to Claude.app's conversation header (even when File/Diff/Terminal
// split panes are open) and renders the exact Shadow DOM capsule and 590px rich popover card.
//
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <ApplicationServices/ApplicationServices.h>
#include <sys/stat.h>
#include <dirent.h>

typedef struct {
    CGRect rect;
    BOOL isSmallIcon;
    BOOL isText;
    BOOL isWideTitle;
} HeaderItem;

static BOOL axGetRect(AXUIElementRef el, CGRect *outRect) {
    CFTypeRef posRef = NULL, sizeRef = NULL;
    if (AXUIElementCopyAttributeValue(el, kAXPositionAttribute, &posRef) != kAXErrorSuccess || !posRef) {
        return NO;
    }
    if (AXUIElementCopyAttributeValue(el, kAXSizeAttribute, &sizeRef) != kAXErrorSuccess || !sizeRef) {
        CFRelease(posRef);
        return NO;
    }
    CGPoint pt = CGPointZero;
    CGSize sz = CGSizeZero;
    BOOL ok = AXValueGetValue(posRef, kAXValueCGPointType, &pt) && AXValueGetValue(sizeRef, kAXValueCGSizeType, &sz);
    CFRelease(posRef);
    CFRelease(sizeRef);
    if (ok && outRect) {
        *outRect = CGRectMake(pt.x, pt.y, sz.width, sz.height);
    }
    return ok;
}

static NSString *axCopyStringAttr(AXUIElementRef el, CFStringRef attr) {
    CFTypeRef ref = NULL;
    if (AXUIElementCopyAttributeValue(el, attr, &ref) != kAXErrorSuccess || !ref) return nil;
    NSString *res = nil;
    if (CFGetTypeID(ref) == CFStringGetTypeID()) {
        res = [(__bridge NSString *)ref copy];
    }
    CFRelease(ref);
    return res;
}

static NSData *snappyDecompressData(const uint8_t *src, size_t srcLen) {
    if (!src || srcLen == 0) return nil;
    size_t i = 0;
    uint64_t ulen = 0;
    int shift = 0;
    while (i < srcLen && shift < 35) {
        uint8_t b = src[i++];
        ulen |= (uint64_t)(b & 0x7f) << shift;
        if (!(b & 0x80)) break;
        shift += 7;
    }
    if (ulen == 0 || ulen > 4 * 1024 * 1024) return nil;
    NSMutableData *out = [NSMutableData dataWithCapacity:(NSUInteger)ulen];
    while (i < srcLen) {
        uint8_t tag = src[i++];
        uint8_t type = tag & 0x03;
        if (type == 0) {
            size_t len = (tag >> 2) + 1;
            if (len > 60) {
                size_t extra = len - 60;
                if (extra > 4 || i + extra > srcLen) return nil;
                len = 0;
                for (size_t k = 0; k < extra; k++) len |= ((size_t)src[i + k]) << (8 * k);
                len += 1;
                i += extra;
            }
            if (i + len > srcLen) return nil;
            [out appendBytes:(src + i) length:len];
            i += len;
        } else {
            size_t len = 0, offset = 0;
            if (type == 1) {
                len = ((tag >> 2) & 0x07) + 4;
                if (i >= srcLen) return nil;
                offset = ((size_t)(tag & 0xe0) << 3) | src[i++];
            } else if (type == 2) {
                len = (tag >> 2) + 1;
                if (i + 2 > srcLen) return nil;
                offset = (size_t)src[i] | ((size_t)src[i + 1] << 8);
                i += 2;
            } else {
                len = (tag >> 2) + 1;
                if (i + 4 > srcLen) return nil;
                offset = (size_t)src[i] | ((size_t)src[i + 1] << 8) | ((size_t)src[i + 2] << 16) | ((size_t)src[i + 3] << 24);
                i += 4;
            }
            NSUInteger curLen = out.length;
            if (offset == 0 || offset > curLen) return nil;
            const uint8_t *bytes = (const uint8_t *)out.bytes;
            for (size_t k = 0; k < len; k++) {
                uint8_t b = bytes[curLen - offset + k];
                [out appendBytes:&b length:1];
                bytes = (const uint8_t *)out.bytes;
                curLen++;
            }
        }
    }
    return out;
}

static NSString *extractLastJsonObjectForKey(NSData *haystack, const char *keyNeedle, const char *jsonStartNeedle) {
    if (!haystack || haystack.length == 0) return nil;
    NSData *keyData = [NSData dataWithBytes:keyNeedle length:strlen(keyNeedle)];
    NSData *jsonStartData = [NSData dataWithBytes:jsonStartNeedle length:strlen(jsonStartNeedle)];
    NSRange searchRange = NSMakeRange(0, haystack.length);
    NSRange lastKeyRange = NSMakeRange(NSNotFound, 0);
    while (searchRange.location < haystack.length) {
        NSRange found = [haystack rangeOfData:keyData options:0 range:searchRange];
        if (found.location == NSNotFound) break;
        lastKeyRange = found;
        NSUInteger nextLoc = found.location + found.length;
        searchRange = NSMakeRange(nextLoc, haystack.length - nextLoc);
    }
    if (lastKeyRange.location == NSNotFound) return nil;
    NSUInteger startSearch = lastKeyRange.location + lastKeyRange.length;
    NSUInteger maxWindow = MIN((NSUInteger)65536, haystack.length - startSearch);
    NSRange startFound = [haystack rangeOfData:jsonStartData options:0 range:NSMakeRange(startSearch, maxWindow)];
    if (startFound.location == NSNotFound) return nil;

    const uint8_t *bytes = (const uint8_t *)haystack.bytes;
    NSUInteger jsonStart = startFound.location;
    int depth = 0;
    BOOL inString = NO;
    BOOL escaped = NO;
    NSUInteger limit = MIN(haystack.length, jsonStart + 131072);
    for (NSUInteger pos = jsonStart; pos < limit; pos++) {
        uint8_t ch = bytes[pos];
        if (inString) {
            if (escaped) { escaped = NO; }
            else if (ch == '\\') { escaped = YES; }
            else if (ch == '"') { inString = NO; }
        } else {
            if (ch == '"') { inString = YES; }
            else if (ch == '{') { depth++; }
            else if (ch == '}') {
                depth--;
                if (depth == 0) {
                    return [[NSString alloc] initWithBytes:(bytes + jsonStart) length:(pos - jsonStart + 1) encoding:NSUTF8StringEncoding];
                }
            }
        }
    }
    return nil;
}

static NSString * const kClaudeBundleId = @"com.anthropic.claudefordesktop";
static NSString * const kAntigravityBundleId = @"com.google.antigravity";

static BOOL parseCssColorIsDark(NSString *rawColor, BOOL *outValid) {
    if (outValid) *outValid = NO;
    if (![rawColor isKindOfClass:[NSString class]]) return NO;
    NSString *s = [[rawColor stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] lowercaseString];
    if (s.length == 0) return NO;

    double r = 0.0, g = 0.0, b = 0.0, a = 1.0;
    BOOL parsed = NO;

    if ([s hasPrefix:@"#"]) {
        NSString *hex = [s substringFromIndex:1];
        NSCharacterSet *nonHex = [[NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdef"] invertedSet];
        if ([hex rangeOfCharacterFromSet:nonHex].location == NSNotFound) {
            if (hex.length == 3) {
                unsigned int rv = 0, gv = 0, bv = 0;
                if (sscanf(hex.UTF8String, "%1x%1x%1x", &rv, &gv, &bv) == 3) {
                    r = rv * 17.0;
                    g = gv * 17.0;
                    b = bv * 17.0;
                    parsed = YES;
                }
            } else if (hex.length == 6 || hex.length == 8) {
                unsigned int rv = 0, gv = 0, bv = 0, av = 255;
                int matched = (hex.length == 6)
                    ? sscanf(hex.UTF8String, "%2x%2x%2x", &rv, &gv, &bv)
                    : sscanf(hex.UTF8String, "%2x%2x%2x%2x", &rv, &gv, &bv, &av);
                if ((hex.length == 6 && matched == 3) || (hex.length == 8 && matched == 4)) {
                    r = (double)rv;
                    g = (double)gv;
                    b = (double)bv;
                    a = (double)av / 255.0;
                    parsed = YES;
                }
            }
        }
    } else if ([s hasPrefix:@"rgb("] || [s hasPrefix:@"rgba("]) {
        double rr = 0.0, gg = 0.0, bb = 0.0, aa = 1.0;
        if (sscanf(s.UTF8String, "rgba(%lf , %lf , %lf , %lf)", &rr, &gg, &bb, &aa) == 4
            || sscanf(s.UTF8String, "rgb(%lf , %lf , %lf)", &rr, &gg, &bb) == 3
            || sscanf(s.UTF8String, "rgb(%lf %lf %lf / %lf)", &rr, &gg, &bb, &aa) == 4
            || sscanf(s.UTF8String, "rgb(%lf %lf %lf)", &rr, &gg, &bb) == 3) {
            r = rr;
            g = gg;
            b = bb;
            a = aa;
            parsed = YES;
        }
    }

    if (!parsed || a < 0.05) return NO;
    double lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (outValid) *outValid = YES;
    return lum < 128.0;
}

static BOOL isSupportedTargetBundle(NSString *bundleId) {
    return [bundleId isEqualToString:kClaudeBundleId]
        || [bundleId isEqualToString:kAntigravityBundleId];
}

@interface OverlayController : NSObject <WKScriptMessageHandler, WKNavigationDelegate>
@property (nonatomic, strong) NSPanel *panel;
@property (nonatomic, strong) WKWebView *webView;
@property (nonatomic, assign) CGFloat currentWidth;
@property (nonatomic, assign) CGFloat currentHeight;
@property (nonatomic, assign) CGFloat capsuleHeight;
@property (nonatomic, assign) BOOL isExpanded;
@property (nonatomic, copy) NSString *lastStatusJson;
@property (nonatomic, strong) NSTimer *trackingTimer;
@property (nonatomic, strong) NSTimer *statusTimer;
@property (nonatomic, assign) CGFloat lastAvailableWidth;
@property (nonatomic, assign) CGFloat lastClaudeWidth;
@property (nonatomic, assign) CGFloat lastRightInset;
@property (nonatomic, assign) NSInteger lastThemeDetected; // -1: uninit, 0: light, 1: dark
@property (nonatomic, assign) NSInteger mouseOutsideTicks;
@property (nonatomic, assign) time_t lastStatusMtime;
@property (nonatomic, assign) time_t lastConfigMtime;
@property (nonatomic, assign) time_t lastAgyConfigMtime;
@property (nonatomic, assign) long lastAgyConfigNsec;
@property (nonatomic, assign) off_t lastAgyConfigSize;
@property (nonatomic, assign) time_t lastAgyStorageMtime;
@property (nonatomic, assign) long lastAgyStorageNsec;
@property (nonatomic, assign) off_t lastAgyStorageSize;
@property (nonatomic, assign) BOOL lastAgyStorageIsDark;
@property (nonatomic, assign) BOOL lastAgyStorageValid;
@property (nonatomic, assign) BOOL lastThemeIsDark;
@property (nonatomic, assign) BOOL lastAgyThemeIsDark;
@property (nonatomic, assign) BOOL lastAgyThemeValid;
@property (nonatomic, copy) NSString *lastThemeBundleId;
@property (nonatomic, assign) BOOL antigravityCdpActive;
@property (nonatomic, copy) NSString *activeTargetBundleId;
@property (nonatomic, copy) NSString *lastTrackedBundleId;

// AXUIElement real-time header anchor cache
@property (nonatomic, assign) pid_t axEnabledPid;
@property (nonatomic, assign) BOOL axPrompted;
@property (nonatomic, assign) NSTimeInterval lastAxScanTime;
@property (nonatomic, assign) CGRect lastScannedWinBounds;
@property (nonatomic, assign) BOOL cachedAxValid;
@property (nonatomic, assign) CGFloat cachedAxAnchorRightX;
@property (nonatomic, assign) CGFloat cachedAxAvailableGap;
@property (nonatomic, assign) CGFloat cachedAxToolbarMidY;
@property (nonatomic, assign) AXUIElementRef cachedToolbar;
@property (nonatomic, assign) NSTimeInterval activeResizeUntil;

// LevelDB zero-permission fallback cache
@property (nonatomic, assign) NSTimeInterval lastLdbScanTime;
@property (nonatomic, assign) time_t lastLdbDirMtime;
@property (nonatomic, assign) CGFloat ldbSidebarWidth;
@property (nonatomic, assign) BOOL ldbSidebarCollapsed;
@property (nonatomic, assign) CGFloat ldbChatRatio;
@end

@implementation OverlayController

- (void)dealloc {
    [[[NSWorkspace sharedWorkspace] notificationCenter] removeObserver:self];
    if (_cachedToolbar) {
        CFRelease(_cachedToolbar);
        _cachedToolbar = NULL;
    }
    [_activeTargetBundleId release];
    [_lastTrackedBundleId release];
    [_lastThemeBundleId release];
    [super dealloc];
}

- (instancetype)init {
    self = [super init];
    if (self) {
        _currentWidth = 376.0;
        _currentHeight = 42.0;
        _capsuleHeight = 34.0;
        _isExpanded = NO;
        _lastStatusJson = @"";
        _lastAvailableWidth = -1.0;
        _lastClaudeWidth = 0.0;
        _lastRightInset = -1.0;
        _lastThemeDetected = -1;
        _lastStatusMtime = 0;
        _lastConfigMtime = 0;
        _lastAgyConfigMtime = 0;
        _lastAgyConfigNsec = 0;
        _lastAgyConfigSize = 0;
        _lastAgyStorageMtime = 0;
        _lastAgyStorageNsec = 0;
        _lastAgyStorageSize = 0;
        _lastAgyStorageIsDark = NO;
        _lastAgyStorageValid = NO;
        _lastThemeIsDark = NO;
        _lastAgyThemeIsDark = NO;
        _lastAgyThemeValid = NO;
        _lastThemeBundleId = nil;
        _antigravityCdpActive = NO;
        _activeTargetBundleId = nil;
        _lastTrackedBundleId = nil;
        _axEnabledPid = 0;
        _axPrompted = NO;
        _lastAxScanTime = 0;
        _lastScannedWinBounds = CGRectZero;
        _cachedAxValid = NO;
        _cachedAxToolbarMidY = 22.0;
        _cachedToolbar = NULL;
        _activeResizeUntil = 0;
        _lastLdbScanTime = 0;
        _lastLdbDirMtime = 0;
        _ldbSidebarWidth = 288.0;
        _ldbSidebarCollapsed = NO;
        _ldbChatRatio = 1.0;
        [self setupPanelAndWebView];
        [self setupWorkspaceObservers];
        if ([self isTargetOrSelfFrontmost]) {
            [self resumeTimers];
        }
    }
    return self;
}

- (BOOL)detectSystemIsDark {
    NSString *style = [[NSUserDefaults standardUserDefaults] stringForKey:@"AppleInterfaceStyle"];
    if (style && [style caseInsensitiveCompare:@"Dark"] == NSOrderedSame) return YES;
    return [NSApp.effectiveAppearance.name containsString:@"Dark"];
}

- (BOOL)detectAntigravityIsDark {
    // 1. Primary: Antigravity Desktop App 2.43+ persists resolved hubSurfaceBackgroundColor in app_storage.json
    NSString *appStoragePath = [@"~/Library/Application Support/Antigravity/app_storage.json" stringByExpandingTildeInPath];
    struct stat ast;
    if (stat(appStoragePath.fileSystemRepresentation, &ast) == 0) {
        if (_lastAgyStorageValid
            && _lastAgyStorageMtime == ast.st_mtimespec.tv_sec
            && _lastAgyStorageNsec == ast.st_mtimespec.tv_nsec
            && _lastAgyStorageSize == ast.st_size) {
            return _lastAgyStorageIsDark;
        }
        _lastAgyStorageMtime = ast.st_mtimespec.tv_sec;
        _lastAgyStorageNsec = ast.st_mtimespec.tv_nsec;
        _lastAgyStorageSize = ast.st_size;
        _lastAgyStorageValid = NO;
        NSData *data = [NSData dataWithContentsOfFile:appStoragePath];
        if (data) {
            NSDictionary *json = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
            if ([json isKindOfClass:[NSDictionary class]]) {
                BOOL colorValid = NO;
                BOOL colorDark = parseCssColorIsDark(json[@"hubSurfaceBackgroundColor"], &colorValid);
                if (colorValid) {
                    _lastAgyStorageIsDark = colorDark;
                    _lastAgyStorageValid = YES;
                    return colorDark;
                }
                for (NSString *key in @[@"theme", @"colorTheme", @"userThemeMode"]) {
                    id val = json[key];
                    if ([val isKindOfClass:[NSString class]] && [(NSString *)val length] > 0) {
                        NSString *lower = [(NSString *)val lowercaseString];
                        if ([lower containsString:@"dark"]) {
                            _lastAgyStorageIsDark = YES;
                            _lastAgyStorageValid = YES;
                            return YES;
                        }
                        if ([lower containsString:@"light"]) {
                            _lastAgyStorageIsDark = NO;
                            _lastAgyStorageValid = YES;
                            return NO;
                        }
                    }
                }
            }
        }
    } else {
        _lastAgyStorageValid = NO;
    }

    // 2. Fallback: Antigravity IDE (VS Code fork) User/settings.json
    NSString *settingsPath = [@"~/Library/Application Support/Antigravity/User/settings.json" stringByExpandingTildeInPath];
    struct stat st;
    if (stat(settingsPath.fileSystemRepresentation, &st) == 0) {
        if (_lastAgyThemeValid
            && _lastAgyConfigMtime == st.st_mtimespec.tv_sec
            && _lastAgyConfigNsec == st.st_mtimespec.tv_nsec
            && _lastAgyConfigSize == st.st_size) {
            return _lastAgyThemeIsDark;
        }
        _lastAgyConfigMtime = st.st_mtimespec.tv_sec;
        _lastAgyConfigNsec = st.st_mtimespec.tv_nsec;
        _lastAgyConfigSize = st.st_size;
        _lastAgyThemeValid = NO;
        NSData *data = [NSData dataWithContentsOfFile:settingsPath];
        if (data) {
            NSDictionary *json = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
            if ([json isKindOfClass:[NSDictionary class]]) {
                NSString *theme = json[@"workbench.colorTheme"];
                if ([theme isKindOfClass:[NSString class]] && theme.length > 0) {
                    NSString *lower = [theme lowercaseString];
                    if ([lower containsString:@"light"]) {
                        _lastAgyThemeIsDark = NO;
                        _lastAgyThemeValid = YES;
                        return NO;
                    }
                    if ([lower containsString:@"dark"] || [lower containsString:@"night"] || [lower containsString:@"monokai"] || [lower containsString:@"dracula"]) {
                        _lastAgyThemeIsDark = YES;
                        _lastAgyThemeValid = YES;
                        return YES;
                    }
                }
            }
        }
    }

    // 3. Final fallback: macOS system appearance
    _lastAgyThemeIsDark = [self detectSystemIsDark];
    _lastAgyThemeValid = NO;
    return _lastAgyThemeIsDark;
}

- (NSString *)resolvedActiveTargetBundleId {
    if (_activeTargetBundleId) return _activeTargetBundleId;
    NSString *frontBundle = [[[NSWorkspace sharedWorkspace] frontmostApplication] bundleIdentifier];
    return isSupportedTargetBundle(frontBundle) ? frontBundle : nil;
}

- (BOOL)detectActiveTargetIsDark {
    NSString *bundleId = [self resolvedActiveTargetBundleId];
    if ([bundleId isEqualToString:kAntigravityBundleId]) {
        return [self detectAntigravityIsDark];
    }
    return [self detectClaudeIsDark];
}

- (BOOL)detectClaudeIsDark {
    NSString *p1 = [@"~/Library/Application Support/Claude-3p/config.json" stringByExpandingTildeInPath];
    NSString *p2 = [@"~/Library/Application Support/Claude/config.json" stringByExpandingTildeInPath];
    for (NSString *path in @[p1, p2]) {
        struct stat st;
        if (stat(path.fileSystemRepresentation, &st) == 0) {
            if (_lastConfigMtime == st.st_mtime && _lastThemeDetected >= 0) {
                return _lastThemeIsDark;
            }
            _lastConfigMtime = st.st_mtime;
            NSData *data = [NSData dataWithContentsOfFile:path];
            if (data) {
                NSDictionary *json = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
                if ([json isKindOfClass:[NSDictionary class]]) {
                    NSString *mode = json[@"userThemeMode"];
                    if ([mode isEqualToString:@"dark"]) { _lastThemeIsDark = YES; return YES; }
                    if ([mode isEqualToString:@"light"]) { _lastThemeIsDark = NO; return NO; }
                }
            }
        }
    }
    _lastThemeIsDark = [NSApp.effectiveAppearance.name containsString:@"Dark"];
    return _lastThemeIsDark;
}

- (NSString *)resolveOverlayHtmlPath {
    NSString *execDir = [[NSProcessInfo processInfo].arguments.firstObject stringByDeletingLastPathComponent];
    NSString *relPath = [[execDir stringByAppendingPathComponent:@"../src/claude-overlay/overlay.html"] stringByStandardizingPath];
    if ([[NSFileManager defaultManager] fileExistsAtPath:relPath]) {
        return relPath;
    }
    return @"/Users/scr/Documents/Project/codex-usage-header/src/claude-overlay/overlay.html";
}

- (void)setupPanelAndWebView {
    NSRect initialFrame = NSMakeRect(100, 100, _currentWidth, _currentHeight);
    _panel = [[NSPanel alloc] initWithContentRect:initialFrame
                                        styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
                                          backing:NSBackingStoreBuffered
                                            defer:NO];
    _panel.level = NSFloatingWindowLevel;
    _panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary | NSWindowCollectionBehaviorStationary;
    _panel.opaque = NO;
    _panel.backgroundColor = [NSColor clearColor];
    _panel.hasShadow = NO;
    _panel.ignoresMouseEvents = NO;
    _panel.hidesOnDeactivate = NO;

    WKWebViewConfiguration *config = [[WKWebViewConfiguration alloc] init];
    WKUserContentController *ucc = [[WKUserContentController alloc] init];
    [ucc addScriptMessageHandler:self name:@"overlay"];
    config.userContentController = ucc;

    [config.preferences setValue:@YES forKey:@"allowFileAccessFromFileURLs"];
    [config setValue:@YES forKey:@"allowUniversalAccessFromFileURLs"];

    _webView = [[WKWebView alloc] initWithFrame:_panel.contentView.bounds configuration:config];
    _webView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    [_webView setValue:@NO forKey:@"drawsBackground"];
    _webView.navigationDelegate = self;

    [_panel.contentView addSubview:_webView];

    NSString *htmlPath = [self resolveOverlayHtmlPath];
    NSString *rootDir = [[htmlPath stringByDeletingLastPathComponent] stringByDeletingLastPathComponent];
    rootDir = [rootDir stringByDeletingLastPathComponent];
    NSURL *fileUrl = [NSURL fileURLWithPath:htmlPath];
    NSURL *accessUrl = [NSURL fileURLWithPath:rootDir];
    [_webView loadFileURL:fileUrl allowingReadAccessToURL:accessUrl];
}

- (NSString *)frontmostTargetBundleId {
    NSRunningApplication *frontApp = [[NSWorkspace sharedWorkspace] frontmostApplication];
    if (!frontApp) return nil;
    if (isSupportedTargetBundle(frontApp.bundleIdentifier)) {
        return frontApp.bundleIdentifier;
    }
    if (frontApp.processIdentifier == getpid() && _panel.isVisible && _activeTargetBundleId) {
        return _activeTargetBundleId;
    }
    return nil;
}

- (BOOL)isTargetOrSelfFrontmost {
    NSString *bundle = [self frontmostTargetBundleId];
    if (bundle) {
        self.activeTargetBundleId = bundle;
        return YES;
    }
    return NO;
}

- (BOOL)isClaudeOrSelfFrontmost {
    return [self isTargetOrSelfFrontmost];
}

- (void)hidePanelOnly {
    if (_panel.isVisible) [_panel orderOut:nil];
    if (_isExpanded) {
        [_webView evaluateJavaScript:@"window.__codexUsageHeaderDebug__?.hidePopover?.();" completionHandler:nil];
        _isExpanded = NO;
    }
}

- (void)hideOverlayAndPause {
    [self hidePanelOnly];
    [self pauseTimers];
}

- (void)resetTargetTrackingCache {
    if (_cachedToolbar) {
        CFRelease(_cachedToolbar);
        _cachedToolbar = NULL;
    }
    _cachedAxValid = NO;
    _axEnabledPid = 0;
    _lastAxScanTime = 0;
    _lastScannedWinBounds = CGRectZero;
    _lastAvailableWidth = -1.0;
    _lastClaudeWidth = 0.0;
    _lastRightInset = -1.0;
    _lastThemeDetected = -1;
}

- (void)setupWorkspaceObservers {
    NSNotificationCenter *center = [[NSWorkspace sharedWorkspace] notificationCenter];
    [center addObserver:self
               selector:@selector(workspaceAppDidActivate:)
                   name:NSWorkspaceDidActivateApplicationNotification
                 object:nil];
    [center addObserver:self
               selector:@selector(workspaceAppDidDeactivate:)
                   name:NSWorkspaceDidDeactivateApplicationNotification
                 object:nil];
    [center addObserver:self
               selector:@selector(workspaceAppDidHide:)
                   name:NSWorkspaceDidHideApplicationNotification
                 object:nil];
    [center addObserver:self
               selector:@selector(workspaceAppDidUnhide:)
                   name:NSWorkspaceDidUnhideApplicationNotification
                 object:nil];
    [center addObserver:self
               selector:@selector(workspaceAppDidTerminate:)
                   name:NSWorkspaceDidTerminateApplicationNotification
                 object:nil];
}

- (void)workspaceAppDidActivate:(NSNotification *)note {
    NSRunningApplication *app = note.userInfo[NSWorkspaceApplicationKey];
    if (isSupportedTargetBundle(app.bundleIdentifier)) {
        dispatch_async(dispatch_get_main_queue(), ^{
            BOOL switchedBundle = ![app.bundleIdentifier isEqualToString:_lastTrackedBundleId];
            if (switchedBundle) {
                self.lastTrackedBundleId = app.bundleIdentifier;
                [self resetTargetTrackingCache];
            }
            self.activeTargetBundleId = app.bundleIdentifier;
            [self resumeTimers];
            if (switchedBundle) {
                [self pollStatusFile];
            }
            [self updateWindowPosition];
        });
    } else if (app.processIdentifier != getpid()) {
        dispatch_async(dispatch_get_main_queue(), ^{
            [self hideOverlayAndPause];
        });
    }
}

- (void)workspaceAppDidDeactivate:(NSNotification *)note {
    NSRunningApplication *app = note.userInfo[NSWorkspaceApplicationKey];
    if (isSupportedTargetBundle(app.bundleIdentifier)) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if (![self isTargetOrSelfFrontmost]) {
                [self hideOverlayAndPause];
            }
        });
    }
}

- (void)workspaceAppDidHide:(NSNotification *)note {
    NSRunningApplication *app = note.userInfo[NSWorkspaceApplicationKey];
    if (isSupportedTargetBundle(app.bundleIdentifier)) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if (![self isTargetOrSelfFrontmost]) {
                [self hideOverlayAndPause];
            }
        });
    }
}

- (void)workspaceAppDidUnhide:(NSNotification *)note {
    NSRunningApplication *app = note.userInfo[NSWorkspaceApplicationKey];
    if (isSupportedTargetBundle(app.bundleIdentifier)) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if ([self isTargetOrSelfFrontmost]) {
                [self resumeTimers];
                [self updateWindowPosition];
            }
        });
    }
}

- (void)workspaceAppDidTerminate:(NSNotification *)note {
    NSRunningApplication *app = note.userInfo[NSWorkspaceApplicationKey];
    if (isSupportedTargetBundle(app.bundleIdentifier)) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if ([app.bundleIdentifier isEqualToString:_lastTrackedBundleId] || [app.bundleIdentifier isEqualToString:_activeTargetBundleId]) {
                [self resetTargetTrackingCache];
                self.activeTargetBundleId = nil;
                self.lastTrackedBundleId = nil;
            }
            if (![self isTargetOrSelfFrontmost]) {
                [self hideOverlayAndPause];
            }
        });
    }
}

- (void)userContentController:(WKUserContentController *)userContentController didReceiveScriptMessage:(WKScriptMessage *)message {
    if (![message.body isKindOfClass:[NSDictionary class]]) return;
    NSDictionary *dict = (NSDictionary *)message.body;
    BOOL expanded = [dict[@"expanded"] boolValue];
    CGFloat w = [dict[@"width"] doubleValue] ?: _currentWidth;
    CGFloat h = [dict[@"height"] doubleValue] ?: _currentHeight;
    CGFloat capH = [dict[@"capsuleHeight"] doubleValue];

    void (^applyUpdate)(void) = ^{
        BOOL changed = (expanded != self.isExpanded)
            || (fabs(w - self.currentWidth) >= 0.5)
            || (fabs(h - self.currentHeight) >= 0.5)
            || (capH > 10.0 && fabs(capH - self.capsuleHeight) >= 0.5);
        self.isExpanded = expanded;
        self.currentWidth = w;
        self.currentHeight = h;
        if (capH > 10.0) self.capsuleHeight = capH;
        if (changed && [self isClaudeOrSelfFrontmost]) {
            [self updateWindowPosition];
        }
    };
    if ([NSThread isMainThread]) {
        applyUpdate();
    } else {
        dispatch_async(dispatch_get_main_queue(), applyUpdate);
    }
}

- (void)adjustTimerSpeed:(NSTimeInterval)desiredInterval {
    if (_trackingTimer && _trackingTimer.isValid && fabs(_trackingTimer.timeInterval - desiredInterval) < 0.005) return;
    if (_trackingTimer) [_trackingTimer invalidate];
    _trackingTimer = [NSTimer scheduledTimerWithTimeInterval:desiredInterval
                                                      target:self
                                                    selector:@selector(updateWindowPosition)
                                                    userInfo:nil
                                                     repeats:YES];
    [[NSRunLoop mainRunLoop] addTimer:_trackingTimer forMode:NSRunLoopCommonModes];
}

- (void)pauseTimers {
    if (_trackingTimer) {
        [_trackingTimer invalidate];
        _trackingTimer = nil;
    }
    if (_statusTimer) {
        [_statusTimer invalidate];
        _statusTimer = nil;
    }
}

- (void)resumeTimers {
    if (!_trackingTimer || !_trackingTimer.isValid) {
        _trackingTimer = [NSTimer scheduledTimerWithTimeInterval:0.04
                                                          target:self
                                                        selector:@selector(updateWindowPosition)
                                                        userInfo:nil
                                                         repeats:YES];
        [[NSRunLoop mainRunLoop] addTimer:_trackingTimer forMode:NSRunLoopCommonModes];
    }
    if (!_statusTimer || !_statusTimer.isValid) {
        _statusTimer = [NSTimer scheduledTimerWithTimeInterval:1.0
                                                        target:self
                                                      selector:@selector(pollStatusFile)
                                                      userInfo:nil
                                                       repeats:YES];
        [[NSRunLoop mainRunLoop] addTimer:_statusTimer forMode:NSRunLoopCommonModes];
        [self pollStatusFile];
    }
}

- (void)startTimers {
    [self resumeTimers];
}

- (void)pollStatusFile {
    NSString *themeBundle = [self resolvedActiveTargetBundleId];
    if (themeBundle && ![themeBundle isEqualToString:_lastThemeBundleId]) {
        self.lastThemeBundleId = themeBundle;
        _lastThemeDetected = -1;
    }
    BOOL isDark = [self detectActiveTargetIsDark];
    if (_lastThemeDetected != (isDark ? 1 : 0)) {
        _lastThemeDetected = (isDark ? 1 : 0);
        NSString *themeJs = [NSString stringWithFormat:@"window.__setTheme && window.__setTheme(%@);", isDark ? @"true" : @"false"];
        [self.webView evaluateJavaScript:themeJs completionHandler:nil];
    }

    NSString *statusPath = [@"~/Library/Application Support/Codex Quota Header/live-status.json" stringByExpandingTildeInPath];
    struct stat st;
    if (stat(statusPath.fileSystemRepresentation, &st) != 0) {
        _antigravityCdpActive = NO;
        return;
    }
    if (st.st_mtime == _lastStatusMtime && _lastStatusMtime > 0) return;

    NSData *data = [NSData dataWithContentsOfFile:statusPath];
    if (!data) return;
    _lastStatusMtime = st.st_mtime;

    BOOL nextAgyCdpActive = NO;
    NSDictionary *parsedObj = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    if ([parsedObj isKindOfClass:[NSDictionary class]]) {
        NSArray *activeClients = parsedObj[@"activeCdpClients"];
        if ([activeClients isKindOfClass:[NSArray class]]) {
            for (id item in activeClients) {
                if ([item isKindOfClass:[NSString class]] && [item isEqualToString:@"antigravity"]) {
                    nextAgyCdpActive = YES;
                    break;
                }
            }
        }
    }
    BOOL cdpStateChanged = (nextAgyCdpActive != _antigravityCdpActive);
    _antigravityCdpActive = nextAgyCdpActive;
    if (cdpStateChanged && [_activeTargetBundleId isEqualToString:kAntigravityBundleId]) {
        if (_antigravityCdpActive) {
            [self hidePanelOnly];
            if (_trackingTimer) {
                [_trackingTimer invalidate];
                _trackingTimer = nil;
            }
        } else {
            [self resumeTimers];
            [self updateWindowPosition];
        }
    }

    NSString *content = [[[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] autorelease];
    if (content && ![content isEqualToString:_lastStatusJson]) {
        self.lastStatusJson = content;
        NSData *escapedData = [NSJSONSerialization dataWithJSONObject:@{@"json": content} options:0 error:nil];
        NSString *wrapper = [[[NSString alloc] initWithData:escapedData encoding:NSUTF8StringEncoding] autorelease];
        NSString *js = [NSString stringWithFormat:@"(() => { try { const payload = JSON.parse(%@.json); window.__updateFromStatusFile(payload); } catch(e) {} })()", wrapper];
        [self.webView evaluateJavaScript:js completionHandler:nil];
    }
}

- (void)pollLevelDbFallbackLayout {
    NSTimeInterval now = [NSDate timeIntervalSinceReferenceDate];
    NSTimeInterval minInterval = (now < _activeResizeUntil) ? 0.35 : 1.5;
    if (now - _lastLdbScanTime < minInterval) return;
    _lastLdbScanTime = now;

    NSString *dir1 = [@"~/Library/Application Support/Claude-3p/Local Storage/leveldb" stringByExpandingTildeInPath];
    NSString *dir2 = [@"~/Library/Application Support/Claude/Local Storage/leveldb" stringByExpandingTildeInPath];
    NSString *ldbDir = nil;
    struct stat dirStat;
    time_t newestDirTime = 0;
    for (NSString *cand in @[dir1, dir2]) {
        if (stat(cand.fileSystemRepresentation, &dirStat) == 0 && dirStat.st_mtime >= newestDirTime) {
            newestDirTime = dirStat.st_mtime;
            ldbDir = cand;
        }
    }
    if (!ldbDir) return;

    // 找出最新的 .log 与 .ldb 文件及其 mtime
    NSString *newestLog = nil, *newestLdb = nil;
    time_t maxFileMtime = newestDirTime;
    time_t logMtime = 0, ldbMtime = 0;
    DIR *dp = opendir(ldbDir.fileSystemRepresentation);
    if (!dp) return;
    struct dirent *entry;
    while ((entry = readdir(dp)) != NULL) {
        NSString *name = [NSString stringWithUTF8String:entry->d_name];
        if (![name hasSuffix:@".log"] && ![name hasSuffix:@".ldb"]) continue;
        NSString *full = [ldbDir stringByAppendingPathComponent:name];
        struct stat fst;
        if (stat(full.fileSystemRepresentation, &fst) != 0) continue;
        if (fst.st_mtime > maxFileMtime) maxFileMtime = fst.st_mtime;
        if ([name hasSuffix:@".log"] && fst.st_mtime >= logMtime) {
            logMtime = fst.st_mtime;
            newestLog = full;
        } else if ([name hasSuffix:@".ldb"] && fst.st_mtime >= ldbMtime) {
            ldbMtime = fst.st_mtime;
            newestLdb = full;
        }
    }
    closedir(dp);

    if (maxFileMtime == _lastLdbDirMtime && _lastLdbDirMtime > 0) return;
    _lastLdbDirMtime = maxFileMtime;

    NSMutableArray<NSData *> *blobs = [NSMutableArray array];
    if (newestLog) {
        NSData *logData = [NSData dataWithContentsOfFile:newestLog];
        if (logData) [blobs addObject:logData];
    }
    if (newestLdb) {
        NSData *ldbData = [NSData dataWithContentsOfFile:newestLdb];
        if (ldbData && ldbData.length > 48) {
            // 对 .ldb 文件直接尝试解析完整原始字节与内部 Snappy 数据块
            [blobs addObject:ldbData];
            const uint8_t *raw = (const uint8_t *)ldbData.bytes;
            size_t len = ldbData.length;
            // LevelDB .ldb 的 5 字节块尾为 [type(1B)=1(snappy), crc(4B)]，从页索引或扫描中还原常见小块
            // 若在 .log 中尚未被合并，.ldb 中也保留了原始索引末尾信息
            size_t footerStart = len - 48;
            size_t o = footerStart;
            uint64_t dummy = 0; int sh = 0;
            // skip metaindex handle (2 varints)
            for (int v = 0; v < 2 && o < len; v++) {
                while (o < len && (raw[o] & 0x80)) o++;
                if (o < len) o++;
            }
            uint64_t idxOff = 0, idxSz = 0;
            sh = 0;
            while (o < len) { uint8_t b = raw[o++]; idxOff |= (uint64_t)(b & 0x7f) << sh; if (!(b & 0x80)) break; sh += 7; }
            sh = 0;
            while (o < len) { uint8_t b = raw[o++]; idxSz |= (uint64_t)(b & 0x7f) << sh; if (!(b & 0x80)) break; sh += 7; }
            (void)dummy;
            if (idxOff + idxSz + 5 <= len && idxSz > 8) {
                NSData *idxBlock = raw[idxOff + idxSz] == 1
                    ? snappyDecompressData(raw + idxOff, (size_t)idxSz)
                    : [NSData dataWithBytes:(raw + idxOff) length:(size_t)idxSz];
                if (idxBlock && idxBlock.length >= 8) {
                    const uint8_t *ib = (const uint8_t *)idxBlock.bytes;
                    uint32_t restarts = 0;
                    memcpy(&restarts, ib + idxBlock.length - 4, 4);
                    if (idxBlock.length >= 4 + 4 * (size_t)restarts) {
                        size_t limit = idxBlock.length - 4 - 4 * (size_t)restarts;
                        size_t p = 0;
                        while (p < limit) {
                            // shared, non_shared, vlen
                            while (p < limit && (ib[p] & 0x80)) p++; if (p < limit) p++;
                            uint64_t nonShared = 0, vlen = 0;
                            sh = 0; while (p < limit) { uint8_t b = ib[p++]; nonShared |= (uint64_t)(b & 0x7f) << sh; if (!(b & 0x80)) break; sh += 7; }
                            sh = 0; while (p < limit) { uint8_t b = ib[p++]; vlen |= (uint64_t)(b & 0x7f) << sh; if (!(b & 0x80)) break; sh += 7; }
                            if (p + nonShared + vlen > limit) break;
                            p += (size_t)nonShared;
                            size_t vp = p; p += (size_t)vlen;
                            uint64_t boff = 0, bsz = 0;
                            sh = 0; while (vp < p) { uint8_t b = ib[vp++]; boff |= (uint64_t)(b & 0x7f) << sh; if (!(b & 0x80)) break; sh += 7; }
                            sh = 0; while (vp < p) { uint8_t b = ib[vp++]; bsz |= (uint64_t)(b & 0x7f) << sh; if (!(b & 0x80)) break; sh += 7; }
                            if (boff + bsz + 1 <= len && raw[boff + bsz] == 1) {
                                NSData *dec = snappyDecompressData(raw + boff, (size_t)bsz);
                                if (dec) [blobs addObject:dec];
                            }
                        }
                    }
                }
            }
        }
    }

    NSString *frameJsonStr = nil;
    NSString *paneJsonStr = nil;
    for (NSData *blob in blobs) {
        if (!frameJsonStr) {
            frameJsonStr = extractLastJsonObjectForKey(blob, "frame-store", "{\"state\":");
        }
        if (!paneJsonStr) {
            paneJsonStr = extractLastJsonObjectForKey(blob, "epitaxy.sidePaneStore.v1", "{\"state\":");
        }
    }

    if (frameJsonStr) {
        NSDictionary *obj = [NSJSONSerialization JSONObjectWithData:[frameJsonStr dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
        NSDictionary *st = [obj isKindOfClass:[NSDictionary class]] ? obj[@"state"] : nil;
        if ([st isKindOfClass:[NSDictionary class]]) {
            if (st[@"collapsed"]) _ldbSidebarCollapsed = [st[@"collapsed"] boolValue];
            if ([st[@"sidebarWidth"] doubleValue] > 100.0) _ldbSidebarWidth = [st[@"sidebarWidth"] doubleValue];
        }
    }
    if (paneJsonStr) {
        NSDictionary *obj = [NSJSONSerialization JSONObjectWithData:[paneJsonStr dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
        NSDictionary *st = [obj isKindOfClass:[NSDictionary class]] ? obj[@"state"] : nil;
        if ([st isKindOfClass:[NSDictionary class]]) {
            NSDictionary *layout = st[@"tileLayout"];
            NSString *curId = st[@"currentSessionId"];
            NSDictionary *bySess = st[@"tileLayoutBySession"];
            if ([curId isKindOfClass:[NSString class]] && [bySess isKindOfClass:[NSDictionary class]]) {
                NSDictionary *sessLayout = bySess[curId];
                if ([sessLayout isKindOfClass:[NSDictionary class]] && [layout[@"root"][@"children"] count] <= 1) {
                    layout = sessLayout;
                }
            }
            NSArray *children = layout[@"root"][@"children"];
            if ([children isKindOfClass:[NSArray class]] && children.count > 1) {
                CGFloat totalFlex = 0.0, chatFlex = 0.0;
                for (NSDictionary *tile in children) {
                    if (![tile isKindOfClass:[NSDictionary class]]) continue;
                    CGFloat fx = [tile[@"flex"] doubleValue];
                    if (fx <= 0) fx = 1.0;
                    totalFlex += fx;
                    if ([tile[@"tileId"] isEqualToString:@"chat"]) chatFlex += fx;
                }
                if (totalFlex > 0.0 && chatFlex > 0.0 && chatFlex < totalFlex) {
                    _ldbChatRatio = chatFlex / totalFlex;
                } else {
                    _ldbChatRatio = 1.0;
                }
            } else {
                _ldbChatRatio = 1.0;
            }
        }
    }
}

- (BOOL)parseToolbarChildren:(AXUIElementRef)tb winBounds:(CGRect)winBounds {
    CGRect tbRect = CGRectZero;
    if (!axGetRect(tb, &tbRect) || tbRect.size.width < 50 || tbRect.size.height < 15) return NO;
    if (tbRect.origin.y > winBounds.origin.y + 44.0 || CGRectGetMaxY(tbRect) < winBounds.origin.y - 4.0) return NO;

    CFTypeRef chRef = NULL;
    if (AXUIElementCopyAttributeValue(tb, kAXChildrenAttribute, &chRef) != kAXErrorSuccess || !chRef) return NO;
    NSArray *groups = (__bridge NSArray *)chRef;
    if (groups.count < 2) { CFRelease(chRef); return NO; }

    // Group 0: title + dropdown
    AXUIElementRef g0 = (__bridge AXUIElementRef)groups[0];
    CGRect g0Rect = CGRectZero;
    axGetRect(g0, &g0Rect);
    CGFloat titleRightX = CGRectGetMaxX(g0Rect);

    // Group Last: action buttons
    AXUIElementRef gLast = (__bridge AXUIElementRef)groups.lastObject;
    CGRect gLastRect = CGRectZero;
    axGetRect(gLast, &gLastRect);

    CFTypeRef btnsRef = NULL;
    AXUIElementCopyAttributeValue(gLast, kAXChildrenAttribute, &btnsRef);
    NSArray *btns = (__bridge NSArray *)btnsRef;
    CGFloat firstBtnX = gLastRect.origin.x;
    if (btns && btns.count > 0) {
        for (id btnObj in btns) {
            CGRect bRect = CGRectZero;
            if (axGetRect((__bridge AXUIElementRef)btnObj, &bRect) && bRect.origin.x >= winBounds.origin.x + 185.0 && bRect.size.width >= 16.0) {
                firstBtnX = bRect.origin.x;
                break;
            }
        }
    }
    if (btnsRef) CFRelease(btnsRef);
    CFRelease(chRef);

    CGFloat anchorX = firstBtnX - 6.0;
    CGFloat gap = anchorX - titleRightX - 8.0;
    if (gap < 40.0) gap = 40.0;

    _cachedAxAnchorRightX = anchorX;
    _cachedAxAvailableGap = gap;
    _cachedAxToolbarMidY = CGRectGetMidY(tbRect) - winBounds.origin.y;
    _cachedAxValid = YES;
    return YES;
}

- (BOOL)scanClaudeHeaderViaAX:(pid_t)claudePid winBounds:(CGRect)winBounds {
    if (!AXIsProcessTrusted()) {
        if (!_axPrompted) {
            _axPrompted = YES;
            NSDictionary *opts = @{(__bridge id)kAXTrustedCheckOptionPrompt: @YES};
            AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)opts);
        }
        _cachedAxValid = NO;
        return NO;
    }

    // 1. Fast path with cachedToolbar (< 0.3ms!)
    if (_cachedToolbar) {
        if ([self parseToolbarChildren:_cachedToolbar winBounds:winBounds]) {
            return YES;
        }
        CFRelease(_cachedToolbar);
        _cachedToolbar = NULL;
    }

    NSTimeInterval now = [NSDate timeIntervalSinceReferenceDate];
    NSTimeInterval minScanInterval = (now < _activeResizeUntil) ? 0.05 : 0.15;
    if (_cachedAxValid && (now - _lastAxScanTime) < minScanInterval && CGRectEqualToRect(winBounds, _lastScannedWinBounds)) {
        return YES;
    }
    _lastAxScanTime = now;
    _lastScannedWinBounds = winBounds;

    AXUIElementRef axApp = AXUIElementCreateApplication(claudePid);
    if (!axApp) return NO;
    if (_axEnabledPid != claudePid) {
        AXUIElementSetAttributeValue(axApp, CFSTR("AXManualAccessibility"), kCFBooleanTrue);
        _axEnabledPid = claudePid;
    }

    CFTypeRef winRef = NULL;
    if (AXUIElementCopyAttributeValue(axApp, kAXMainWindowAttribute, &winRef) != kAXErrorSuccess || !winRef) {
        AXUIElementCopyAttributeValue(axApp, kAXFocusedWindowAttribute, &winRef);
    }
    if (!winRef) {
        CFTypeRef winsRef = NULL;
        if (AXUIElementCopyAttributeValue(axApp, kAXWindowsAttribute, &winsRef) == kAXErrorSuccess && winsRef) {
            NSArray *wins = (__bridge NSArray *)winsRef;
            if (wins.count > 0) {
                winRef = CFRetain((__bridge CFTypeRef)wins[0]);
            }
            CFRelease(winsRef);
        }
    }
    CFRelease(axApp);
    if (!winRef) {
        _cachedAxValid = NO;
        return NO;
    }

    CGFloat headerTop = winBounds.origin.y - 4.0;
    CGFloat headerBottom = winBounds.origin.y + 44.0;

    NSMutableArray *stack = [NSMutableArray arrayWithObject:@{@"el": (__bridge id)winRef, @"depth": @0}];
    CFRelease(winRef);

    AXUIElementRef foundTb = NULL;
    NSInteger visited = 0;
    while (stack.count > 0 && visited < 450) {
        NSDictionary *node = stack.lastObject;
        [stack removeLastObject];
        AXUIElementRef el = (__bridge AXUIElementRef)node[@"el"];
        NSInteger depth = [node[@"depth"] integerValue];
        visited++;

        CGRect rect = CGRectZero;
        BOOL hasRect = axGetRect(el, &rect);
        if (hasRect && rect.size.width > 0 && rect.size.height > 0) {
            if (rect.origin.y > headerBottom || CGRectGetMaxY(rect) < headerTop) {
                continue; // 剪枝：完全脱离顶部栏区域
            }
        }

        NSString *role = axCopyStringAttr(el, kAXRoleAttribute);
        if ([role isEqualToString:@"AXToolbar"]) {
            NSString *title = axCopyStringAttr(el, kAXTitleAttribute);
            if (![title isEqualToString:@"Files controls"]) {
                if ([self parseToolbarChildren:el winBounds:winBounds]) {
                    foundTb = el;
                    break;
                }
            }
        }

        if (depth < 38) {
            CFTypeRef childrenRef = NULL;
            if (AXUIElementCopyAttributeValue(el, kAXChildrenAttribute, &childrenRef) == kAXErrorSuccess && childrenRef) {
                NSArray *children = (__bridge NSArray *)childrenRef;
                for (NSInteger idx = (NSInteger)children.count - 1; idx >= 0; idx--) {
                    [stack addObject:@{@"el": children[idx], @"depth": @(depth + 1)}];
                }
                CFRelease(childrenRef);
            }
        }
    }

    if (foundTb) {
        _cachedToolbar = (AXUIElementRef)CFRetain(foundTb);
        return YES;
    }

    _cachedAxValid = NO;
    return NO;
}

- (BOOL)scanAntigravityHeaderViaAX:(pid_t)agyPid winBounds:(CGRect)winBounds {
    if (!AXIsProcessTrusted()) {
        _cachedAxValid = NO;
        return NO;
    }

    NSTimeInterval now = [NSDate timeIntervalSinceReferenceDate];
    NSTimeInterval minScanInterval = (now < _activeResizeUntil) ? 0.08 : 0.25;
    if (_cachedAxValid && (now - _lastAxScanTime) < minScanInterval && CGRectEqualToRect(winBounds, _lastScannedWinBounds)) {
        return YES;
    }
    _lastAxScanTime = now;
    _lastScannedWinBounds = winBounds;

    AXUIElementRef axApp = AXUIElementCreateApplication(agyPid);
    if (!axApp) return NO;
    if (_axEnabledPid != agyPid) {
        AXUIElementSetAttributeValue(axApp, CFSTR("AXManualAccessibility"), kCFBooleanTrue);
        _axEnabledPid = agyPid;
    }

    CFTypeRef winRef = NULL;
    if (AXUIElementCopyAttributeValue(axApp, kAXMainWindowAttribute, &winRef) != kAXErrorSuccess || !winRef) {
        AXUIElementCopyAttributeValue(axApp, kAXFocusedWindowAttribute, &winRef);
    }
    if (!winRef) {
        CFTypeRef winsRef = NULL;
        if (AXUIElementCopyAttributeValue(axApp, kAXWindowsAttribute, &winsRef) == kAXErrorSuccess && winsRef) {
            NSArray *wins = (__bridge NSArray *)winsRef;
            if (wins.count > 0) winRef = CFRetain((__bridge CFTypeRef)wins[0]);
            CFRelease(winsRef);
        }
    }
    CFRelease(axApp);
    if (!winRef) {
        _cachedAxValid = NO;
        return NO;
    }

    CGFloat headerTop = winBounds.origin.y - 4.0;
    CGFloat headerBottom = winBounds.origin.y + 48.0;
    CGFloat rightEdge = CGRectGetMaxX(winBounds);
    CGFloat minBtnX = rightEdge - 320.0;
    CGFloat bestLeftX = rightEdge;
    CGFloat centerSum = 0.0;
    NSInteger count = 0;

    NSMutableArray *stack = [NSMutableArray arrayWithObject:@{@"el": (__bridge id)winRef, @"depth": @0}];
    CFRelease(winRef);

    NSInteger visited = 0;
    while (stack.count > 0 && visited < 380) {
        NSDictionary *node = stack.lastObject;
        [stack removeLastObject];
        AXUIElementRef el = (__bridge AXUIElementRef)node[@"el"];
        NSInteger depth = [node[@"depth"] integerValue];
        visited++;

        CGRect rect = CGRectZero;
        BOOL hasRect = axGetRect(el, &rect);
        if (hasRect && rect.size.width > 0 && rect.size.height > 0) {
            if (rect.origin.y > headerBottom || CGRectGetMaxY(rect) < headerTop) continue;
        }

        NSString *role = axCopyStringAttr(el, kAXRoleAttribute);
        if (([role isEqualToString:@"AXButton"] || [role isEqualToString:@"AXCheckBox"] || [role isEqualToString:@"AXMenuButton"])
            && hasRect && rect.size.width >= 14.0 && rect.size.width <= 120.0 && rect.size.height >= 14.0 && rect.size.height <= 42.0
            && rect.origin.x >= minBtnX && rect.origin.x < rightEdge - 2.0
            && rect.origin.y >= headerTop && CGRectGetMaxY(rect) <= headerBottom) {
            if (rect.origin.x < bestLeftX) bestLeftX = rect.origin.x;
            centerSum += CGRectGetMidY(rect) - winBounds.origin.y;
            count++;
        }

        if (depth < 32) {
            CFTypeRef childrenRef = NULL;
            if (AXUIElementCopyAttributeValue(el, kAXChildrenAttribute, &childrenRef) == kAXErrorSuccess && childrenRef) {
                NSArray *children = (__bridge NSArray *)childrenRef;
                for (NSInteger idx = (NSInteger)children.count - 1; idx >= 0; idx--) {
                    [stack addObject:@{@"el": children[idx], @"depth": @(depth + 1)}];
                }
                CFRelease(childrenRef);
            }
        }
    }

    if (count > 0 && bestLeftX < rightEdge) {
        _cachedAxAnchorRightX = bestLeftX - 8.0;
        _cachedAxAvailableGap = MAX(80.0, (_cachedAxAnchorRightX - winBounds.origin.x) - 360.0);
        _cachedAxToolbarMidY = MAX(14.0, MIN(28.0, centerSum / (CGFloat)count));
        _cachedAxValid = YES;
        return YES;
    }

    _cachedAxValid = NO;
    return NO;
}

- (void)updateWindowPosition {
    if (![self isTargetOrSelfFrontmost]) {
        [self hideOverlayAndPause];
        return;
    }

    NSString *bundleId = _activeTargetBundleId;
    BOOL isAntigravity = [bundleId isEqualToString:kAntigravityBundleId];
    if (![bundleId isEqualToString:_lastTrackedBundleId]) {
        self.lastTrackedBundleId = bundleId;
        [self resetTargetTrackingCache];
    }

    if (isAntigravity && _antigravityCdpActive) {
        [self hidePanelOnly];
        if (_trackingTimer) {
            [_trackingTimer invalidate];
            _trackingTimer = nil;
        }
        return;
    }

    NSArray<NSRunningApplication *> *apps = [[NSWorkspace sharedWorkspace] runningApplications];
    NSRunningApplication *targetApp = nil;
    for (NSRunningApplication *app in apps) {
        if ([app.bundleIdentifier isEqualToString:bundleId]) {
            targetApp = app;
            break;
        }
    }

    if (!targetApp || targetApp.isHidden) {
        [self hideOverlayAndPause];
        return;
    }

    CFArrayRef windowList = CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID);
    if (!windowList) return;

    CGRect mainTargetBounds = CGRectZero;
    CGFloat maxArea = 0;
    BOOL found = NO;

    for (NSDictionary *info in (__bridge NSArray *)windowList) {
        if ([info[(__bridge NSString *)kCGWindowOwnerPID] intValue] == targetApp.processIdentifier) {
            int layer = [info[(__bridge NSString *)kCGWindowLayer] intValue];
            if (layer != 0) continue;

            NSDictionary *bounds = info[(__bridge NSString *)kCGWindowBounds];
            CGFloat w = [bounds[@"Width"] doubleValue];
            CGFloat h = [bounds[@"Height"] doubleValue];
            CGFloat area = w * h;
            if (area > maxArea && w >= 500 && h >= 300) {
                maxArea = area;
                mainTargetBounds = CGRectMake([bounds[@"X"] doubleValue],
                                              [bounds[@"Y"] doubleValue],
                                              w, h);
                found = YES;
            }
        }
    }
    CFRelease(windowList);

    if (!found) {
        if (!_isExpanded && _panel.isVisible) [_panel orderOut:nil];
        return;
    }

    CGFloat targetW = mainTargetBounds.size.width;
    CGFloat anchorRightX = mainTargetBounds.origin.x + targetW - (isAntigravity ? 140.0 : 196.0);
    CGFloat availableGap = MAX(100.0, targetW - (isAntigravity ? 140.0 : 196.0) - (isAntigravity ? 340.0 : 450.0));
    CGFloat toolbarMidY = isAntigravity ? 20.0 : 22.0;

    if (isAntigravity) {
        if ([self scanAntigravityHeaderViaAX:targetApp.processIdentifier winBounds:mainTargetBounds]) {
            anchorRightX = _cachedAxAnchorRightX;
            availableGap = _cachedAxAvailableGap;
            toolbarMidY = _cachedAxToolbarMidY;
        }
    } else if ([self scanClaudeHeaderViaAX:targetApp.processIdentifier winBounds:mainTargetBounds]) {
        anchorRightX = _cachedAxAnchorRightX;
        availableGap = _cachedAxAvailableGap;
        toolbarMidY = _cachedAxToolbarMidY;
    } else {
        [self pollLevelDbFallbackLayout];
        CGFloat sidebarW = _ldbSidebarCollapsed ? 0.0 : _ldbSidebarWidth;
        CGFloat contentW = MAX(320.0, targetW - sidebarW);
        if (_ldbChatRatio < 0.99) {
            CGFloat chatW = contentW * _ldbChatRatio;
            CGFloat splitX = mainTargetBounds.origin.x + sidebarW + chatW;
            anchorRightX = splitX - 196.0;
            availableGap = MAX(44.0, chatW - 196.0 - 210.0);
        } else {
            anchorRightX = mainTargetBounds.origin.x + targetW - 196.0;
            availableGap = MAX(80.0, contentW - 196.0 - 240.0);
        }
    }

    NSTimeInterval now = [NSDate timeIntervalSinceReferenceDate];
    BOOL isMouseDragging = ([NSEvent pressedMouseButtons] != 0);
    BOOL isMoving = (fabs(targetW - _lastClaudeWidth) > 0.5) || (fabs(availableGap - _lastAvailableWidth) > 0.5);
    if (isMouseDragging || isMoving) {
        _activeResizeUntil = now + 0.8;
    }
    [self adjustTimerSpeed:(now < _activeResizeUntil ? 0.016 : 0.15)];

    CGFloat primaryScreenH = NSScreen.screens[0].frame.size.height;
    CGFloat screenMinX = NSScreen.screens[0].frame.origin.x;
    for (NSScreen *scr in NSScreen.screens) {
        CGFloat topY = primaryScreenH - NSMaxY(scr.frame);
        CGRect qRect = CGRectMake(scr.frame.origin.x, topY, scr.frame.size.width, scr.frame.size.height);
        if (CGRectContainsPoint(qRect, CGPointMake(CGRectGetMidX(mainTargetBounds), CGRectGetMidY(mainTargetBounds)))) {
            screenMinX = scr.frame.origin.x;
            break;
        }
    }

    CGFloat targetX = anchorRightX - _currentWidth + 4.0;
    CGFloat rightInset = 0.0;
    if (_isExpanded) {
        CGFloat minAllowedX = MAX(screenMinX + 8.0, mainTargetBounds.origin.x + 8.0);
        if (targetX < minAllowedX) {
            rightInset = minAllowedX - targetX;
            targetX = minAllowedX;
        }
    }

    if (fabs(availableGap - _lastAvailableWidth) > 1.0
        || fabs(targetW - _lastClaudeWidth) > 1.0
        || fabs(rightInset - _lastRightInset) > 1.0) {
        _lastAvailableWidth = availableGap;
        _lastClaudeWidth = targetW;
        _lastRightInset = rightInset;
        NSString *layoutJs = [NSString stringWithFormat:@"window.__setClaudeLayout && window.__setClaudeLayout(%.0f, %.0f, %.0f);", availableGap, targetW, rightInset];
        [self.webView evaluateJavaScript:layoutJs completionHandler:nil];
    }

    // 垂直对齐到顶栏按钮中线（Claude 默认 22px，Antigravity 默认 20px）
    CGFloat topPadding = MAX(1.0, toolbarMidY - (_capsuleHeight / 2.0) - 3.0);
    CGFloat targetY = primaryScreenH - (mainTargetBounds.origin.y + topPadding + _currentHeight);

    NSRect targetFrame = NSMakeRect(targetX, targetY, _currentWidth, _currentHeight);
    if (!NSEqualRects(targetFrame, _panel.frame)) {
        [_panel setFrame:targetFrame display:YES animate:NO];
    }

    if (!_panel.isVisible) {
        [_panel orderFront:nil];
    }

    if (_isExpanded) {
        NSPoint mouseLoc = [NSEvent mouseLocation];
        if (!NSPointInRect(mouseLoc, _panel.frame)) {
            self.mouseOutsideTicks++;
            if (self.mouseOutsideTicks >= 3) {
                [self.webView evaluateJavaScript:@"window.__codexUsageHeaderDebug__?.hidePopover?.();" completionHandler:nil];
            }
        } else {
            self.mouseOutsideTicks = 0;
        }
    } else {
        self.mouseOutsideTicks = 0;
    }
}

- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
    _lastThemeDetected = -1;
    _lastAvailableWidth = -1.0;
    [self pollStatusFile];
    if ([self isClaudeOrSelfFrontmost]) {
        [self updateWindowPosition];
    }
}

@end

int main(int argc, const char * argv[]) {
    @autoreleasepool {
        NSApplication *app = [NSApplication sharedApplication];
        [app setActivationPolicy:NSApplicationActivationPolicyAccessory];
        OverlayController *controller = [[OverlayController alloc] init];
        (void)controller;
        [app run];
    }
    return 0;
}
