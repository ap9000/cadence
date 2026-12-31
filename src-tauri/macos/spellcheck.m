#import <Cocoa/Cocoa.h>
#import <stdlib.h>
#import <string.h>

static NSInteger gSpellDocTag = 0;
static BOOL gHasSpellDocTag = NO;

static NSInteger cadence_spell_doc_tag(void) {
    if (!gHasSpellDocTag) {
        gSpellDocTag = [NSSpellChecker uniqueSpellDocumentTag];
        gHasSpellDocTag = YES;
    }
    return gSpellDocTag;
}

static char *cadence_dup_utf8(NSData *data) {
    if (data == nil || data.length == 0) {
        char *empty = (char *)malloc(3);
        if (empty != NULL) {
            empty[0] = '[';
            empty[1] = ']';
            empty[2] = '\0';
        }
        return empty;
    }
    char *buf = (char *)malloc(data.length + 1);
    if (buf == NULL) {
        return NULL;
    }
    memcpy(buf, data.bytes, data.length);
    buf[data.length] = '\0';
    return buf;
}

void cadence_macos_free_string(char *ptr) {
    if (ptr != NULL) {
        free(ptr);
    }
}

char *cadence_macos_spellcheck_text(const char *utf8_text) {
    if (utf8_text == NULL || utf8_text[0] == '\0') {
        return cadence_dup_utf8(nil);
    }

    NSString *text = [NSString stringWithUTF8String:utf8_text];
    if (text == nil || text.length == 0) {
        return cadence_dup_utf8(nil);
    }

    __block char *jsonOut = NULL;

    void (^work)(void) = ^{
        @autoreleasepool {
            NSSpellChecker *checker = [NSSpellChecker sharedSpellChecker];
            NSInteger tag = cadence_spell_doc_tag();
            NSOrthography *orthography = nil;
            NSTextCheckingTypes types =
                (NSTextCheckingTypes)(NSTextCheckingTypeSpelling | NSTextCheckingTypeCorrection);

            NSArray<NSTextCheckingResult *> *results =
                [checker checkString:text
                               range:NSMakeRange(0, text.length)
                               types:types
                             options:nil
              inSpellDocumentWithTag:tag
                         orthography:&orthography
                           wordCount:NULL];

            NSString *lang = nil;
            if (orthography != nil &&
                orthography.dominantLanguage.length > 0 &&
                ![orthography.dominantLanguage isEqualToString:@"und"]) {
                lang = orthography.dominantLanguage;
            }
            if (lang == nil || lang.length == 0) {
                lang = [checker language];
            }
            if (lang == nil || lang.length == 0) {
                lang = @"en";
            }

            NSMutableArray<NSMutableDictionary<NSString *, id> *> *ordered =
                [NSMutableArray arrayWithCapacity:MIN(results.count, (NSUInteger)80)];
            NSMutableDictionary<NSNumber *, NSMutableDictionary<NSString *, id> *> *byLocation =
                [NSMutableDictionary dictionaryWithCapacity:MIN(results.count, (NSUInteger)80)];

            for (NSTextCheckingResult *res in results) {
                NSRange r = res.range;
                if (r.location == NSNotFound || r.length == 0 || NSMaxRange(r) > text.length) {
                    continue;
                }

                NSString *word = [text substringWithRange:r];
                if (word.length == 0) {
                    continue;
                }

                NSNumber *locKey = @(r.location);
                NSMutableDictionary<NSString *, id> *entry = byLocation[locKey];
                if (entry == nil) {
                    if (ordered.count >= 80) {
                        break;
                    }
                    entry = [NSMutableDictionary dictionaryWithDictionary:@{
                        @"from": @(r.location),
                        @"to": @(NSMaxRange(r)),
                        @"word": word,
                        @"guesses": [NSMutableArray array]
                    }];
                    byLocation[locKey] = entry;
                    [ordered addObject:entry];
                }

                NSString *correction = nil;
                if (res.resultType == NSTextCheckingTypeCorrection &&
                    res.replacementString.length > 0) {
                    correction = res.replacementString;
                } else {
                    correction = [checker correctionForWordRange:r
                                                        inString:text
                                                        language:lang
                                          inSpellDocumentWithTag:tag];
                }

                if (correction.length > 0 && ![correction isEqualToString:word]) {
                    if (entry[@"correction"] == nil) {
                        entry[@"correction"] = correction;
                    }
                }

                NSMutableArray<NSString *> *guessList = entry[@"guesses"];
                if (correction.length > 0 &&
                    ![correction isEqualToString:word] &&
                    ![guessList containsObject:correction]) {
                    [guessList insertObject:correction atIndex:0];
                }

                if (guessList.count < 4) {
                    NSArray<NSString *> *guesses =
                        [checker guessesForWordRange:r
                                            inString:text
                                            language:lang
                              inSpellDocumentWithTag:tag];
                    for (NSString *g in guesses) {
                        if (g.length == 0 || [g isEqualToString:word]) {
                            continue;
                        }
                        if (![guessList containsObject:g]) {
                            [guessList addObject:g];
                            if (guessList.count >= 4) {
                                break;
                            }
                        }
                    }
                }
            }

            NSError *err = nil;
            NSData *data = [NSJSONSerialization dataWithJSONObject:ordered
                                                           options:0
                                                             error:&err];
            if (err == nil && data != nil) {
                jsonOut = cadence_dup_utf8(data);
            } else {
                jsonOut = cadence_dup_utf8(nil);
            }
        }
    };

    if ([NSThread isMainThread]) {
        work();
    } else {
        dispatch_sync(dispatch_get_main_queue(), work);
    }

    return jsonOut;
}

void cadence_macos_learn_word(const char *utf8_word) {
    if (utf8_word == NULL || utf8_word[0] == '\0') return;
    NSString *word = [NSString stringWithUTF8String:utf8_word];
    if (word.length == 0) return;

    void (^work)(void) = ^{
        [[NSSpellChecker sharedSpellChecker] learnWord:word];
    };
    if ([NSThread isMainThread]) {
        work();
    } else {
        dispatch_sync(dispatch_get_main_queue(), work);
    }
}

void cadence_macos_ignore_word(const char *utf8_word) {
    if (utf8_word == NULL || utf8_word[0] == '\0') return;
    NSString *word = [NSString stringWithUTF8String:utf8_word];
    if (word.length == 0) return;

    void (^work)(void) = ^{
        NSInteger tag = cadence_spell_doc_tag();
        [[NSSpellChecker sharedSpellChecker] ignoreWord:word inSpellDocumentWithTag:tag];
    };
    if ([NSThread isMainThread]) {
        work();
    } else {
        dispatch_sync(dispatch_get_main_queue(), work);
    }
}
