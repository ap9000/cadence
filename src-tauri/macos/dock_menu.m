#import <Cocoa/Cocoa.h>
#import <Carbon/Carbon.h>
#import <objc/runtime.h>

typedef void (*CadenceDockCallback)(const char *kind, const char *payload);

static CadenceDockCallback gCallback = NULL;
static NSMutableArray<NSDictionary<NSString *, NSString *> *> *gRecentDocs = nil;
static id gMenuTarget = nil;
static EventHotKeyRef gHotKeyRef = NULL;
static EventHandlerRef gHotKeyHandlerRef = NULL;
static BOOL gDockMethodInstalled = NO;

@interface CadenceDockMenuTarget : NSObject
- (void)handleOpenRecent:(NSMenuItem *)sender;
- (void)handleQuickCapture:(NSMenuItem *)sender;
- (void)handleDailyNote:(NSMenuItem *)sender;
- (void)handleNewNote:(NSMenuItem *)sender;
@end

@implementation CadenceDockMenuTarget

- (void)activateAppAndNotify:(const char *)kind payload:(const char *)payload {
    [NSApp activateIgnoringOtherApps:YES];
    if (gCallback != NULL) {
        gCallback(kind, payload ? payload : "");
    }
}

- (void)handleOpenRecent:(NSMenuItem *)sender {
    NSString *path = (NSString *)sender.representedObject;
    if ([path isKindOfClass:[NSString class]] && path.length > 0) {
        [self activateAppAndNotify:"open" payload:path.UTF8String];
    }
}

- (void)handleQuickCapture:(NSMenuItem *)sender {
    (void)sender;
    [self activateAppAndNotify:"quick-capture" payload:""];
}

- (void)handleDailyNote:(NSMenuItem *)sender {
    (void)sender;
    [self activateAppAndNotify:"daily-note" payload:""];
}

- (void)handleNewNote:(NSMenuItem *)sender {
    (void)sender;
    [self activateAppAndNotify:"new-note" payload:""];
}

@end

static NSMenu *cadence_application_dock_menu(id self, SEL _cmd, NSApplication *sender) {
    (void)self;
    (void)_cmd;
    (void)sender;

    NSMenu *menu = [[NSMenu alloc] initWithTitle:@"Cadence"];
    [menu setAutoenablesItems:NO];

    if (gMenuTarget == nil) {
        gMenuTarget = [[CadenceDockMenuTarget alloc] init];
    }

    if (gRecentDocs != nil && gRecentDocs.count > 0) {
        NSMenuItem *header = [[NSMenuItem alloc] initWithTitle:@"Recent Files"
                                                        action:nil
                                                 keyEquivalent:@""];
        [header setEnabled:NO];
        [menu addItem:header];

        for (NSDictionary<NSString *, NSString *> *entry in gRecentDocs) {
            NSString *title = entry[@"title"];
            NSString *path = entry[@"path"];
            if (title.length == 0 || path.length == 0) {
                continue;
            }
            NSMenuItem *item = [[NSMenuItem alloc] initWithTitle:title
                                                          action:@selector(handleOpenRecent:)
                                                   keyEquivalent:@""];
            [item setTarget:gMenuTarget];
            [item setRepresentedObject:path];
            [item setEnabled:YES];
            [menu addItem:item];
        }

        [menu addItem:[NSMenuItem separatorItem]];
    }

    NSMenuItem *captureItem = [[NSMenuItem alloc] initWithTitle:@"Quick Capture…"
                                                         action:@selector(handleQuickCapture:)
                                                  keyEquivalent:@""];
    [captureItem setTarget:gMenuTarget];
    [captureItem setEnabled:YES];
    [menu addItem:captureItem];

    NSMenuItem *dailyItem = [[NSMenuItem alloc] initWithTitle:@"Today's Daily Note"
                                                       action:@selector(handleDailyNote:)
                                                keyEquivalent:@""];
    [dailyItem setTarget:gMenuTarget];
    [dailyItem setEnabled:YES];
    [menu addItem:dailyItem];

    NSMenuItem *newNoteItem = [[NSMenuItem alloc] initWithTitle:@"New Note"
                                                         action:@selector(handleNewNote:)
                                                  keyEquivalent:@""];
    [newNoteItem setTarget:gMenuTarget];
    [newNoteItem setEnabled:YES];
    [menu addItem:newNoteItem];

    return menu;
}

static OSStatus cadence_hotkey_handler(EventHandlerCallRef nextHandler, EventRef theEvent, void *userData) {
    (void)nextHandler;
    (void)theEvent;
    (void)userData;
    dispatch_async(dispatch_get_main_queue(), ^{
        [NSApp activateIgnoringOtherApps:YES];
        if (gCallback != NULL) {
            gCallback("quick-capture", "");
        }
    });
    return noErr;
}

static void cadence_ensure_dock_method_installed_on_main(void) {
    if (gDockMethodInstalled) {
        return;
    }
    id delegate = [NSApp delegate];
    if (delegate == nil) {
        return;
    }
    Class delegateClass = object_getClass(delegate);
    if (delegateClass == Nil) {
        return;
    }
    SEL sel = @selector(applicationDockMenu:);
    const char *types = "@@:@";
    if (!class_addMethod(delegateClass, sel, (IMP)cadence_application_dock_menu, types)) {
        class_replaceMethod(delegateClass, sel, (IMP)cadence_application_dock_menu, types);
    }
    gDockMethodInstalled = YES;
}

void cadence_macos_install_dock_menu(CadenceDockCallback callback) {
    gCallback = callback;
    dispatch_async(dispatch_get_main_queue(), ^{
        if (gMenuTarget == nil) {
            gMenuTarget = [[CadenceDockMenuTarget alloc] init];
        }
        if (gRecentDocs == nil) {
            gRecentDocs = [[NSMutableArray alloc] init];
        }
        cadence_ensure_dock_method_installed_on_main();
    });
}

void cadence_macos_set_recent_files(const char *const *titles, const char *const *paths, size_t count) {
    NSMutableArray<NSDictionary<NSString *, NSString *> *> *nextList =
        [[NSMutableArray alloc] initWithCapacity:count];
    for (size_t i = 0; i < count; i++) {
        if (titles[i] == NULL || paths[i] == NULL) continue;
        NSString *title = [NSString stringWithUTF8String:titles[i]];
        NSString *path = [NSString stringWithUTF8String:paths[i]];
        if (title.length > 0 && path.length > 0) {
            [nextList addObject:@{ @"title": title, @"path": path }];
        }
    }
    dispatch_async(dispatch_get_main_queue(), ^{
        gRecentDocs = nextList;
        cadence_ensure_dock_method_installed_on_main();
    });
}

void cadence_macos_note_recent_file(const char *abs_path) {
    if (abs_path == NULL) return;
    NSString *pathStr = [NSString stringWithUTF8String:abs_path];
    if (pathStr.length == 0) return;
    dispatch_async(dispatch_get_main_queue(), ^{
        NSURL *url = [NSURL fileURLWithPath:pathStr];
        if (url != nil) {
            [[NSDocumentController sharedDocumentController] noteNewRecentDocumentURL:url];
        }
    });
}

int cadence_macos_set_global_hotkey(int enabled) {
    __block int result = 0;
    void (^work)(void) = ^{
        if (gHotKeyRef != NULL) {
            UnregisterEventHotKey(gHotKeyRef);
            gHotKeyRef = NULL;
        }
        if (!enabled) {
            result = 1;
            return;
        }
        if (gHotKeyHandlerRef == NULL) {
            EventTypeSpec eventType;
            eventType.eventClass = kEventClassKeyboard;
            eventType.eventKind = kEventHotKeyPressed;
            InstallApplicationEventHandler(
                &cadence_hotkey_handler,
                1,
                &eventType,
                NULL,
                &gHotKeyHandlerRef
            );
        }
        EventHotKeyID hotKeyID;
        hotKeyID.signature = 'CDNC';
        hotKeyID.id = 1;
        // Option + Shift + Space — zero Accessibility permission prompt required
        OSStatus status = RegisterEventHotKey(
            kVK_Space,
            optionKey | shiftKey,
            hotKeyID,
            GetApplicationEventTarget(),
            0,
            &gHotKeyRef
        );
        result = (status == noErr) ? 1 : 0;
    };

    if ([NSThread isMainThread]) {
        work();
    } else {
        dispatch_sync(dispatch_get_main_queue(), work);
    }
    return result;
}
