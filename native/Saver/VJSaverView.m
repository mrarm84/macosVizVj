// VJSaver.saver — a launcher screen saver.
// macOS screen savers run in a sandboxed host (legacyScreenSaver) that gets no camera access
// and exits on any key, so the real show lives in VJSaver.app. When the system starts this
// saver, it opens vjsaver://show; the app covers the screens above the saver and keeps running
// until ESC. The preview in System Settings just draws an animated card.

#import <ScreenSaver/ScreenSaver.h>

@interface VJSaverView : ScreenSaverView
@property (nonatomic) BOOL launched;
@property (nonatomic) double t;
@end

@implementation VJSaverView

- (instancetype)initWithFrame:(NSRect)frame isPreview:(BOOL)isPreview {
    if ((self = [super initWithFrame:frame isPreview:isPreview])) {
        [self setAnimationTimeInterval:1.0 / 30.0];
    }
    return self;
}

- (void)startAnimation {
    [super startAnimation];
    if (!self.isPreview && !self.launched) {
        self.launched = YES;
        NSURL *url = [NSURL URLWithString:@"vjsaver://show"];
        if (![[NSWorkspace sharedWorkspace] openURL:url]) {
            NSURL *app = [[NSWorkspace sharedWorkspace] URLForApplicationWithBundleIdentifier:@"local.vjsaver.app"];
            if (app) {
                NSWorkspaceOpenConfiguration *cfg = [NSWorkspaceOpenConfiguration configuration];
                cfg.arguments = @[ @"--show" ];
                [[NSWorkspace sharedWorkspace] openApplicationAtURL:app configuration:cfg completionHandler:nil];
            }
        }
    }
}

- (void)stopAnimation {
    [super stopAnimation];
    self.launched = NO;
}

- (void)drawRect:(NSRect)rect {
    NSRect b = self.bounds;
    [[NSColor blackColor] setFill];
    NSRectFill(b);
    CGFloat cx = NSMidX(b), cy = NSMidY(b), r = MIN(b.size.width, b.size.height) * 0.22;
    for (int i = 0; i < 64; i++) {
        double a = i / 64.0 * M_PI * 2.0;
        double v = 0.3 + 0.7 * fabs(sin(self.t * 2.0 + i * 0.37) * cos(self.t * 0.7 + i * 0.11));
        [[NSColor colorWithHue:fmod(i / 64.0 + self.t * 0.05, 1.0) saturation:0.9 brightness:1 alpha:1] setStroke];
        NSBezierPath *p = [NSBezierPath bezierPath];
        [p moveToPoint:NSMakePoint(cx + cos(a) * r * 1.15, cy + sin(a) * r * 1.15)];
        [p lineToPoint:NSMakePoint(cx + cos(a) * r * (1.15 + v * 0.6), cy + sin(a) * r * (1.15 + v * 0.6))];
        p.lineWidth = MAX(1.0, r * 0.04);
        [p stroke];
    }
    NSGradient *g = [[NSGradient alloc] initWithColors:@[ [NSColor colorWithHue:fmod(self.t * 0.05, 1) saturation:0.8 brightness:1 alpha:1], [NSColor colorWithHue:fmod(self.t * 0.05 + 0.5, 1) saturation:0.9 brightness:0.3 alpha:1] ]];
    [g drawInBezierPath:[NSBezierPath bezierPathWithOvalInRect:NSMakeRect(cx - r, cy - r, r * 2, r * 2)] relativeCenterPosition:NSMakePoint(-0.3, 0.4)];
    NSDictionary *attrs = @{ NSFontAttributeName : [NSFont boldSystemFontOfSize:MAX(9, r * 0.22)], NSForegroundColorAttributeName : [NSColor whiteColor] };
    NSString *s = self.isPreview ? @"VJ SAVER" : @"starting VJ Saver…";
    NSSize sz = [s sizeWithAttributes:attrs];
    [s drawAtPoint:NSMakePoint(cx - sz.width / 2, cy - r * 1.9 - sz.height) withAttributes:attrs];
}

- (void)animateOneFrame {
    self.t += 1.0 / 30.0;
    [self setNeedsDisplay:YES];
}

- (BOOL)hasConfigureSheet { return NO; }
- (NSWindow *)configureSheet { return nil; }

@end
