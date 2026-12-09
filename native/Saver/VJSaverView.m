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
    // same look as the page loader: black, hairline rose curves, tiny lowercase text
    NSRect b = self.bounds;
    [[NSColor blackColor] setFill];
    NSRectFill(b);
    CGFloat cx = NSMidX(b), cy = NSMidY(b) + b.size.height * 0.06, R = MIN(b.size.width, b.size.height) * 0.17;
    double t = self.t;
    for (int j = 0; j < 5; j++) {
        double ph = t * (0.12 + j * 0.03) * (j % 2 ? -1 : 1) + j * 0.7;
        double rr = R * (0.45 + j * 0.14) * 0.9;
        NSBezierPath *p = [NSBezierPath bezierPath];
        for (int i = 0; i <= 360; i++) {
            double a = i / 360.0 * M_PI * 2.0;
            double r = rr * (1 + 0.25 * sin(5 * a + ph) * cos(8 * a - ph * 0.6));
            NSPoint pt = NSMakePoint(cx + cos(a + ph * 0.3) * r, cy + sin(a + ph * 0.3) * r);
            if (i == 0) [p moveToPoint:pt]; else [p lineToPoint:pt];
        }
        p.lineWidth = self.isPreview ? 0.5 : 0.75;
        [[NSColor colorWithHue:fmod((170 + j * 38 + t * 12) / 360.0, 1.0) saturation:0.9 brightness:1 alpha:0.18 + 0.08 * (4 - j)] setStroke];
        [p stroke];
    }
    CGFloat fs = self.isPreview ? 7 : 10;
    NSFont *font = [NSFont monospacedSystemFontOfSize:fs weight:NSFontWeightLight];
    NSDictionary *attrs = @{ NSFontAttributeName : font, NSKernAttributeName : @(fs * 0.5),
                             NSForegroundColorAttributeName : [NSColor colorWithWhite:1 alpha:0.55] };
    NSString *s = @"vj saver";
    NSSize sz = [s sizeWithAttributes:attrs];
    CGFloat ty = cy - R * 1.45;
    [s drawAtPoint:NSMakePoint(cx - sz.width / 2 + fs * 0.25, ty) withAttributes:attrs];
    // thin indeterminate line under the text
    CGFloat w = self.isPreview ? 60 : 120, x0 = cx - w / 2, ly = ty - fs * 1.2;
    [[NSColor colorWithWhite:1 alpha:0.12] setFill];
    NSRectFill(NSMakeRect(x0, ly, w, 1));
    double f = fmod(t * 0.5, 1.0);
    NSGradient *g = [[NSGradient alloc] initWithStartingColor:[NSColor colorWithRed:0.42 green:1 blue:0.88 alpha:1]
                                                  endingColor:[NSColor colorWithRed:1 green:0.18 blue:0.54 alpha:1]];
    [g drawInRect:NSMakeRect(x0 + w * f * 0.7, ly, w * 0.3, 1) angle:0];
}

- (void)animateOneFrame {
    self.t += 1.0 / 30.0;
    [self setNeedsDisplay:YES];
}

- (BOOL)hasConfigureSheet { return NO; }
- (NSWindow *)configureSheet { return nil; }

@end
