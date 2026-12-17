import Foundation
import AppKit
import AVFoundation
import CoreGraphics
import Darwin

final class PetVoiceRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private var samples = Data()
    private var lastSpeechTime: Double = 0
    private var lastSpeechByte: Int = 0
    private let maxBytes = 16000 * 2 * 120
    private var engine: AVAudioEngine?

    var totalBytes: Int {
        lock.lock()
        let count = samples.count
        lock.unlock()
        return count
    }

    var latestSpeechTime: Double {
        lock.lock()
        let t = lastSpeechTime
        lock.unlock()
        return t
    }

    func hasSpeechSince(_ byteOffset: Int) -> Bool {
        lock.lock()
        let ok = lastSpeechByte > byteOffset && (samples.count - byteOffset) >= 1600
        lock.unlock()
        return ok
    }

    func start() throws {
        stop()
        let audio = AVAudioEngine()
        let input = audio.inputNode
        let inputFormat = input.outputFormat(forBus: 0)
        guard inputFormat.channelCount > 0, inputFormat.sampleRate > 0 else {
            throw NSError(domain: "PetVoiceRecorder", code: 1, userInfo: [NSLocalizedDescriptionKey: "No audio input device"])
        }
        guard let targetFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true),
              let converter = AVAudioConverter(from: inputFormat, to: targetFormat) else {
            throw NSError(domain: "PetVoiceRecorder", code: 2, userInfo: [NSLocalizedDescriptionKey: "PCM16 16kHz converter unavailable"])
        }
        converter.primeMethod = .none
        lock.lock()
        samples.removeAll(keepingCapacity: true)
        lastSpeechTime = ProcessInfo.processInfo.systemUptime
        lastSpeechByte = 0
        lock.unlock()

        input.installTap(onBus: 0, bufferSize: 1024, format: inputFormat) { [weak self] buffer, _ in
            guard let self else { return }
            let ratio = targetFormat.sampleRate / max(1.0, buffer.format.sampleRate)
            let capacity = AVAudioFrameCount(ceil(Double(buffer.frameLength) * ratio)) + 32
            guard let outBuffer = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: capacity) else { return }
            var supplied = false
            var convError: NSError?
            let status = converter.convert(to: outBuffer, error: &convError) { _, outStatus in
                if supplied { outStatus.pointee = .noDataNow; return nil }
                supplied = true; outStatus.pointee = .haveData; return buffer
            }
            guard status != .error, outBuffer.frameLength > 0, let ptr = outBuffer.int16ChannelData?[0] else { return }
            let sampleCount = Int(outBuffer.frameLength)
            var sumSq = 0.0
            for i in 0..<sampleCount {
                let norm = Double(ptr[i]) / 32768.0
                sumSq += norm * norm
            }
            let rms = sampleCount > 0 ? sqrt(sumSq / Double(sampleCount)) : 0.0
            let raw = Data(bytes: ptr, count: sampleCount * 2)
            self.lock.lock()
            if self.samples.count < self.maxBytes {
                let remaining = self.maxBytes - self.samples.count
                self.samples.append(raw.prefix(remaining))
            }
            if rms > 0.012 {
                self.lastSpeechTime = ProcessInfo.processInfo.systemUptime
                self.lastSpeechByte = self.samples.count
            }
            self.lock.unlock()
        }
        try audio.start()
        engine = audio
    }

    func stop() {
        if let audio = engine {
            audio.inputNode.removeTap(onBus: 0)
            audio.stop()
        }
        engine = nil
    }

    private func writeWave(_ pcm: Data, to path: String) -> Bool {
        guard pcm.count >= 1600 else { return false }
        var wav = Data(capacity: 44 + pcm.count)
        func appendLE32(_ value: UInt32) { var v = value.littleEndian; wav.append(Data(bytes: &v, count: 4)) }
        func appendLE16(_ value: UInt16) { var v = value.littleEndian; wav.append(Data(bytes: &v, count: 2)) }
        wav.append(contentsOf: "RIFF".utf8); appendLE32(UInt32(36 + pcm.count))
        wav.append(contentsOf: "WAVE".utf8); wav.append(contentsOf: "fmt ".utf8)
        appendLE32(16); appendLE16(1); appendLE16(1)
        appendLE32(16000); appendLE32(32000); appendLE16(2); appendLE16(16)
        wav.append(contentsOf: "data".utf8); appendLE32(UInt32(pcm.count))
        wav.append(pcm)
        do {
            let url = URL(fileURLWithPath: path)
            try wav.write(to: url, options: .atomic)
            try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: path)
            return true
        } catch {
            return false
        }
    }

    func snapshotWav(fromByteOffset startByte: Int, to path: String) -> (ok: Bool, endBytes: Int) {
        lock.lock()
        let total = samples.count & ~1
        let clamped = max(0, min(startByte & ~1, total))
        let count = (total - clamped) & ~1
        let slice = count >= 1600 ? samples.subdata(in: clamped..<(clamped + count)) : Data()
        lock.unlock()
        guard count >= 1600 else { return (false, clamped) }
        return (writeWave(slice, to: path), clamped + count)
    }

    func stopAndSnapshotWav(fromByteOffset startByte: Int, to path: String) -> (ok: Bool, endBytes: Int) {
        stop()
        let result = snapshotWav(fromByteOffset: startByte, to: path)
        lock.lock()
        samples.removeAll(keepingCapacity: false)
        lock.unlock()
        return result
    }

    func stopAndWriteWav(to path: String) -> Bool {
        return stopAndSnapshotWav(fromByteOffset: 0, to: path).ok
    }
}

func croppedPetSprite(_ image:NSImage)->NSImage?{
    guard let cg=image.cgImage(forProposedRect:nil,context:nil,hints:nil)else{return nil};let rep=NSBitmapImageRep(cgImage:cg)
    guard rep.bitsPerSample==8,!rep.isPlanar,rep.samplesPerPixel==4,let pixels=rep.bitmapData else{return nil}
    let alpha=rep.bitmapFormat.contains(.alphaFirst) ? 0:3;var left=cg.width,top=cg.height,right=0,bottom=0
    for y in 0..<cg.height{for x in 0..<cg.width{if pixels[y*rep.bytesPerRow+x*4+alpha]>8{left=min(left,x);top=min(top,y);right=max(right,x);bottom=max(bottom,y)}}}
    guard left<=right,top<=bottom,let cropped=cg.cropping(to:CGRect(x:left,y:top,width:right-left+1,height:bottom-top+1))else{return nil}
    return NSImage(cgImage:cropped,size:NSSize(width:cropped.width,height:cropped.height))
}
func petLayout(_ image:NSImage,multiplier:Double)->(NSSize,NSRect){let width=max(24,(120*multiplier).rounded()),height=floor(image.size.height*width/image.size.width),margin=4.0,padding=ceil(max(width+2*margin,height+2*margin)*0.16),topPadding=ceil(max(width+2*margin,height+2*margin)*0.40);return(NSSize(width:width+2*margin+2*padding,height:height+2*margin+padding+topPadding),NSRect(x:padding+margin,y:padding+margin,width:width,height:height))}
@MainActor final class PetImage:NSView {
    var image:NSImage?;var spriteRect=NSRect.zero;var outlined=false;var listening=false;var phase=0.0;var listenTime=0.0;var clicked:((Int)->Void)?,dragged:(()->Void)?,menuRequested:((NSEvent)->Void)?
    private var contourSize=NSSize.zero,contourRect=NSRect.zero,contourScale=0.0,contourPixels=[UInt8](),contourIndices=[Int](),contourAngles=[Double](),pixelWidth=0,pixelHeight=0
    var renderedFrames=0
    func imageRect()->NSRect{if spriteRect != .zero{return spriteRect};guard let image=image else{return .zero};let available=bounds.insetBy(dx:6,dy:6),scale=min(available.width/image.size.width,available.height/image.size.height),size=NSSize(width:image.size.width*scale,height:image.size.height*scale);return NSRect(x:bounds.midX-size.width/2,y:bounds.midY-size.height/2,width:size.width,height:size.height)}
    func contourImage()->CGImage?{
        let scale=window?.backingScaleFactor ?? 1,rect=imageRect()
        if contourSize != bounds.size || contourScale != scale || contourRect != rect {
            contourSize=bounds.size;contourScale=scale;contourRect=rect;pixelWidth=max(1,Int(bounds.width*scale));pixelHeight=max(1,Int(bounds.height*scale));contourIndices=[];contourAngles=[]
            var sprite=[UInt8](repeating:0,count:pixelWidth*pixelHeight*4)
            guard let image=image?.cgImage(forProposedRect:nil,context:nil,hints:nil),let context=CGContext(data:&sprite,width:pixelWidth,height:pixelHeight,bitsPerComponent:8,bytesPerRow:pixelWidth*4,space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue)else{return nil}
            context.interpolationQuality = .high;context.draw(image,in:CGRect(x:rect.minX*scale,y:rect.minY*scale,width:rect.width*scale,height:rect.height*scale))
            contourPixels=[UInt8](repeating:0,count:sprite.count);let radius=max(1,Int(2*scale))
            for y in 0..<pixelHeight{for x in 0..<pixelWidth{let i=(y*pixelWidth+x)*4;guard sprite[i+3]<128 else{continue};var edge=false
                for dy in -radius...radius{for dx in -radius...radius where dx*dx+dy*dy<=radius*radius{let px=x+dx,py=y+dy;if px>=0 && py>=0 && px<pixelWidth && py<pixelHeight && sprite[(py*pixelWidth+px)*4+3]>=128{edge=true;break}};if edge{break}}
                if edge{contourIndices.append(i);contourAngles.append(atan2(Double(y)-Double(pixelHeight)/2,Double(x)-Double(pixelWidth)/2))}
            }}
        }
        for (n,i) in contourIndices.enumerated(){let value=UInt8(max(0,min(255,(127.5*(1-cos(2*contourAngles[n]-phase))).rounded())));contourPixels[i]=value;contourPixels[i+1]=value;contourPixels[i+2]=value;contourPixels[i+3]=255}
        guard let provider=CGDataProvider(data:Data(contourPixels) as CFData)else{return nil}
        return CGImage(width:pixelWidth,height:pixelHeight,bitsPerComponent:8,bitsPerPixel:32,bytesPerRow:pixelWidth*4,space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGBitmapInfo(rawValue:CGImageAlphaInfo.premultipliedLast.rawValue),provider:provider,decode:nil,shouldInterpolate:false,intent:.defaultIntent)
    }
    private func drawListeningVectorBubble(_ ctx:CGContext,sprite sr:NSRect){
        let headroom=max(12.0,bounds.maxY-sr.maxY)
        let t=listenTime
        let bob=CGFloat(sin(t*2.6))*headroom*0.04
        let uSize=max(10.0,headroom*0.64)
        let badgeR=min(uSize*0.44,headroom*0.33)
        let mCx=max(badgeR+6,min(bounds.maxX-badgeR-6,sr.minX+sr.width*0.39))
        let cy=min(bounds.maxY-badgeR-5,sr.maxY+headroom*0.50+bob)
        let cream=CGColor(red:0.992,green:0.988,blue:0.973,alpha:1.0)
        let ink=CGColor(red:0.118,green:0.125,blue:0.153,alpha:1.0)
        let strokeW=max(1.4,sr.width*0.026)

        ctx.saveGState()
        // Thought-bubble trail dots between sprite top and microphone bubble
        let d1=uSize*0.145, d2=uSize*0.095
        let dot1Y=cy-badgeR-uSize*0.05-d1+CGFloat(sin(t*3.8))*uSize*0.02
        let dot2Y=dot1Y-uSize*0.05-d2+CGFloat(sin(t*3.8+1.1))*uSize*0.02
        ctx.setFillColor(cream); ctx.setStrokeColor(ink); ctx.setLineWidth(max(1.1,strokeW*0.85))
        if dot2Y>=sr.maxY-4 { let r2=CGRect(x:mCx-d2*1.1,y:dot2Y,width:d2,height:d2); ctx.fillEllipse(in:r2); ctx.strokeEllipse(in:r2) }
        if dot1Y>=sr.maxY-4 { let r1=CGRect(x:mCx-d1*0.6,y:dot1Y,width:d1,height:d1); ctx.fillEllipse(in:r1); ctx.strokeEllipse(in:r1) }

        // Ambient rising mini vector bubbles
        let sides:[CGFloat]=[-1.22,1.26], phases=[0.0,0.52]
        for b in 0..<2 {
            let cyc=(t*0.72+phases[b]).truncatingRemainder(dividingBy:1.0)
            let bAlpha=CGFloat(sin(Double.pi*cyc))*0.88
            if bAlpha>0.03 {
                let mr=max(2.0,uSize*(b==1 ? 0.083:0.068))
                let mxPos=mCx+sides[b]*badgeR*(1.15+CGFloat(cyc)*0.18)
                let ease=1.0-pow(1.0-cyc,3.0)
                let myStart=cy-badgeR*0.25, myEnd=min(bounds.maxY-mr-4,cy+badgeR*0.92)
                let myPos=myStart+(myEnd-myStart)*CGFloat(ease)
                if mxPos-mr>=3 && mxPos+mr<=bounds.maxX-3 && myPos+mr<=bounds.maxY-3 {
                    let bRect=CGRect(x:mxPos-mr,y:myPos-mr,width:mr*2,height:mr*2)
                    ctx.setFillColor(CGColor(red:0.992,green:0.988,blue:0.973,alpha:bAlpha))
                    ctx.setStrokeColor(CGColor(red:0.118,green:0.125,blue:0.153,alpha:bAlpha))
                    ctx.setLineWidth(max(1.0,strokeW*0.68))
                    ctx.fillEllipse(in:bRect); ctx.strokeEllipse(in:bRect)
                }
            }
        }

        // Sound-wave arcs flanking the bubble
        ctx.setLineCap(.round)
        for wv in 0..<2 {
            let pulse=max(0.0,sin(t*5.2-Double(wv)*1.15))
            let wAlpha=CGFloat(0.40+0.60*pulse)
            let wr=badgeR*(1.22+CGFloat(wv)*0.24)
            if mCx-wr>=3 && mCx+wr<=bounds.maxX-3 && cy+wr<=bounds.maxY-3 {
                ctx.setStrokeColor(CGColor(red:0.937,green:0.267,blue:0.267,alpha:wAlpha))
                ctx.setLineWidth(max(1.2,strokeW*0.74))
                ctx.addArc(center:CGPoint(x:mCx,y:cy),radius:wr,startAngle:CGFloat(-34.0*Double.pi/180.0),endAngle:CGFloat(34.0*Double.pi/180.0),clockwise:false)
                ctx.strokePath()
                ctx.addArc(center:CGPoint(x:mCx,y:cy),radius:wr,startAngle:CGFloat(146.0*Double.pi/180.0),endAngle:CGFloat(214.0*Double.pi/180.0),clockwise:false)
                ctx.strokePath()
            }
        }

        // Main circular bubble + vector microphone
        let bubbleRect=CGRect(x:mCx-badgeR,y:cy-badgeR,width:badgeR*2,height:badgeR*2)
        ctx.setFillColor(cream); ctx.fillEllipse(in:bubbleRect)
        let hr=badgeR*CGFloat(0.84+0.12*sin(t*5.2))
        ctx.setFillColor(CGColor(red:0.937,green:0.267,blue:0.267,alpha:0.24))
        ctx.fillEllipse(in:CGRect(x:mCx-hr,y:cy-hr,width:hr*2,height:hr*2))
        ctx.setStrokeColor(ink); ctx.setLineWidth(max(1.4,strokeW*0.95)); ctx.strokeEllipse(in:bubbleRect)

        let mw=badgeR*0.52, mh=badgeR*0.84
        let capRect=CGRect(x:mCx-mw*0.5,y:cy-badgeR*0.28,width:mw,height:mh)
        let capPath=CGPath(roundedRect:capRect,cornerWidth:mw*0.48,cornerHeight:mw*0.48,transform:nil)
        ctx.addPath(capPath); ctx.setFillColor(CGColor(red:0.937,green:0.267,blue:0.267,alpha:1.0)); ctx.fillPath()
        ctx.setStrokeColor(ink); ctx.setLineWidth(max(1.2,strokeW*0.72)); ctx.setLineJoin(.round)
        ctx.addPath(capPath); ctx.strokePath()
        let cupR=badgeR*0.44, cupCy=capRect.minY+mh*0.32
        ctx.addArc(center:CGPoint(x:mCx,y:cupCy),radius:cupR,startAngle:CGFloat.pi*1.06,endAngle:CGFloat.pi*1.94,clockwise:false)
        ctx.strokePath()
        let stemTop=cupCy-cupR, stemBot=cy-badgeR*0.66
        ctx.move(to:CGPoint(x:mCx,y:stemTop)); ctx.addLine(to:CGPoint(x:mCx,y:stemBot)); ctx.strokePath()
        ctx.move(to:CGPoint(x:mCx-badgeR*0.30,y:stemBot)); ctx.addLine(to:CGPoint(x:mCx+badgeR*0.30,y:stemBot)); ctx.strokePath()
        ctx.restoreGState()
    }
    override var acceptsFirstResponder:Bool{false}
    override func draw(_ dirtyRect:NSRect){let sr=imageRect();NSGraphicsContext.current?.imageInterpolation = .high;image?.draw(in:sr);if outlined,let contour=contourImage(){NSGraphicsContext.current?.cgContext.draw(contour,in:bounds)};if listening,let ctx=NSGraphicsContext.current?.cgContext{drawListeningVectorBubble(ctx,sprite:sr)};renderedFrames+=1}
    override func mouseDown(with event:NSEvent){clicked?(event.clickCount)}
    override func mouseDragged(with event:NSEvent){dragged?();window?.performDrag(with:event)}
    override func rightMouseDown(with event:NSEvent){menuRequested?(event)}
}
@MainActor final class PreviewWindow:NSWindow {var closed:()->Void = {};override func cancelOperation(_ sender:Any?){closed()}}
@MainActor final class CapsulePanel:NSPanel {
    override var canBecomeKey:Bool{true}
    override var canBecomeMain:Bool{false}
    var dismissHandler:(()->Void)?
    override func cancelOperation(_ sender:Any?){dismissHandler?()}
}
@MainActor final class CapsuleTextView:NSTextView {
    var onSubmit:((String)->Void)?,onEscape:(()->Void)?,onResize:(()->Void)?,onDraftChange:((String)->Void)?
    var suppressDraftNotification=false
    override func keyDown(with event:NSEvent){
        if event.keyCode==53 { onEscape?(); return }
        if event.keyCode==36 || event.keyCode==76 {
            if hasMarkedText() { super.keyDown(with:event); return }
            if event.modifierFlags.contains(.shift) {
                insertNewlineIgnoringFieldEditor(nil); onResize?(); return
            }
            if !event.modifierFlags.intersection([.command,.control,.option]).isEmpty { super.keyDown(with:event); return }
            let trimmed=string.replacingOccurrences(of:"\r\n",with:"\n").trimmingCharacters(in:.whitespacesAndNewlines)
            if !trimmed.isEmpty { string=""; onResize?(); onSubmit?(trimmed) }
            return
        }
        super.keyDown(with:event); onResize?()
    }
    override func didChangeText(){ super.didChangeText(); onResize?(); if !suppressDraftNotification && !hasMarkedText() { onDraftChange?(string) } }
}
@MainActor final class PetHost:NSObject,NSApplicationDelegate,NSWindowDelegate {
    var config:[String:Any]=[:],mode:[String:Any]=[:],directory="",owner:pid_t=0,panel:NSPanel?,preview:PreviewWindow?,imageView:PetImage?,previewImage:NSImageView?,previewLabel:NSTextField?,bubble:NSPanel?,capsule:CapsulePanel?,capsuleText:CapsuleTextView?,capsuleVoiceButton:NSButton?,voiceRecorder:PetVoiceRecorder?,voiceRecording=false,voiceTranscribing=false,voiceStopping=false,remoteVoiceActive=false,voicePendingId="",voicePendingWav="",voiceSessionId="",voiceSeq=0,voiceLastAppliedSeq = -1,voiceSegStartBytes=0,voiceLastSentBytes=0,voiceLastReqTime:Double=0,voicePendingTailWavName="",voiceAnchorStart=0,voiceAnchorLen=0,voiceAnchorText="",sharedDraftText="",lastRemoteVoiceRev = -1,lastRemoteDraftRev = -1,isRequestingMicPermission=false,submittedInputs:[[String:Any]]=[],lastNotice="",timer:Timer?,animationTimer:Timer?,pendingClick:DispatchWorkItem?,started=ProcessInfo.processInfo.systemUptime,previewVersion="",sizeMultiplier=1.0
    func read(_ name:String)->[String:Any]{guard let data=try? Data(contentsOf:URL(fileURLWithPath:directory+"/"+name)),let value=try? JSONSerialization.jsonObject(with:data) as? [String:Any] else{return[:]};return value}
    func write(_ name:String,_ value:[String:Any]){if let data=try? JSONSerialization.data(withJSONObject:value){try? data.write(to:URL(fileURLWithPath:directory+"/"+name),options:.atomic)}}
    func applicationDidFinishLaunching(_ notification:Notification){
        guard CommandLine.arguments.count==2,let data=try? Data(contentsOf:URL(fileURLWithPath:CommandLine.arguments[1])),let value=try? JSONSerialization.jsonObject(with:data) as? [String:Any],let dir=value["directory"] as? String,let pid=value["ownerPid"] as? Int,let asset=value["asset"] as? String,let original=NSImage(contentsOfFile:asset),let image=croppedPetSprite(original),let screen=NSScreen.main else{NSApplication.shared.terminate(nil);return}
        config=value;directory=dir;owner=pid_t(pid)
        sizeMultiplier=readSize();let (size,sprite)=petLayout(image,multiplier:sizeMultiplier)
        let rect=NSRect(x:screen.visibleFrame.maxX-size.width-24,y:screen.visibleFrame.minY+24,width:size.width,height:size.height),pet=NSPanel(contentRect:rect,styleMask:[.borderless,.nonactivatingPanel],backing:.buffered,defer:false)
        pet.isOpaque=false;pet.backgroundColor = .clear;pet.hasShadow=false;pet.level = .floating;pet.collectionBehavior=[.canJoinAllSpaces,.fullScreenAuxiliary];pet.isReleasedWhenClosed=false
        let view=PetImage(frame:NSRect(origin:.zero,size:rect.size));view.image=image;view.spriteRect=sprite;view.clicked={[weak self] clicks in self?.click(clicks)};view.dragged={[weak self] in self?.pendingClick?.cancel()};view.menuRequested={[weak self] event in self?.configurationMenu(event)};pet.contentView=view;panel=pet;imageView=view;pet.orderFrontRegardless()
        timer=Timer(timeInterval:0.12,repeats:true){[weak self] _ in MainActor.assumeIsolated{self?.tick()}};RunLoop.main.add(timer!,forMode:.common);animationTimer=Timer(timeInterval:1.0/30,repeats:true){[weak self] _ in MainActor.assumeIsolated{guard let self=self,let view=self.imageView,(view.outlined || view.listening) else{return};let elapsed=ProcessInfo.processInfo.systemUptime-self.started;view.phase=4*Double.pi*elapsed/3;view.listenTime=elapsed;view.needsDisplay=true}};RunLoop.main.add(animationTimer!,forMode:.common);tick()
    }
    func readSize()->Double{guard let file=config["settingsPath"] as? String,let bytes=try? Data(contentsOf:URL(fileURLWithPath:file)),let preferences=try? JSONSerialization.jsonObject(with:bytes) as? [String:Any],let value=preferences["size_multiplier"] as? Double,value.isFinite else{return sizeMultiplier};return max(0.3,min(3,value))}
    func refreshSize(){let value=readSize();guard value != sizeMultiplier,let view=imageView,let image=view.image,let panel=panel else{return};sizeMultiplier=value;let (size,sprite)=petLayout(image,multiplier:value),old=panel.frame;panel.setFrame(NSRect(x:old.midX-size.width/2,y:old.minY,width:size.width,height:size.height),display:true);view.frame=NSRect(origin:.zero,size:size);view.spriteRect=sprite;view.needsDisplay=true}
    func click(_ count:Int){
        pendingClick?.cancel();if count>=2{closePreview();openChat();return}
        let click=DispatchWorkItem{[weak self] in MainActor.assumeIsolated{guard let self=self else{return};if self.mode["cu"] as? Bool==true && self.mode["cuMode"] as? String=="virtual" {self.preview==nil ? self.openPreview():self.closePreview()}else{self.openChat()}}};pendingClick=click;DispatchQueue.main.asyncAfter(deadline:.now()+NSEvent.doubleClickInterval,execute:click)
    }
    func openChat(_ page:String="chat"){
        write("open-chat.json",["id":UUID().uuidString,"at":ISO8601DateFormatter().string(from:Date()),"page":page])
        guard let executable=mode["dshExe"] as? String,!executable.isEmpty,let range=executable.range(of:".app/") else{return};let appPath=String(executable[..<range.lowerBound])+".app",options=NSWorkspace.OpenConfiguration();options.activates=true;options.createsNewApplicationInstance=false
        NSWorkspace.shared.openApplication(at:URL(fileURLWithPath:appPath),configuration:options){_,_ in}
    }
    func isEnglish()->Bool{ (mode["locale"] as? String)?.lowercased().hasPrefix("en") == true }
    func openPreview(){
        guard let pet=panel else{return};let screen=NSScreen.screens.first(where:{$0.frame.intersects(pet.frame)}) ?? NSScreen.main;guard let screen=screen else{return}
        let en=isEnglish()
        let window=PreviewWindow(contentRect:screen.visibleFrame,styleMask:[.titled,.closable,.resizable],backing:.buffered,defer:false);window.setFrame(screen.visibleFrame,display:true);window.title=en ? "NewMate · Space Read-Only Preview" : "NewMate · Space 只读预览";window.isReleasedWhenClosed=false;window.level = .normal;window.collectionBehavior=[.canJoinAllSpaces,.fullScreenAuxiliary];window.closed={[weak self] in self?.closePreview()}
        let root=NSView(frame:NSRect(origin:.zero,size:screen.visibleFrame.size)),image=NSImageView(frame:root.bounds);image.imageScaling = .scaleProportionallyUpOrDown;image.autoresizingMask=[.width,.height];root.addSubview(image)
        let label=NSTextField(labelWithString:en ? "Waiting for target window frame; preview does not forward input" : "等待目标窗口画面；预览不转发输入");label.frame=NSRect(x:16,y:16,width:root.bounds.width-32,height:44);label.autoresizingMask=[.width];root.addSubview(label);window.contentView=root;preview=window;previewImage=image;previewLabel=label;window.makeKeyAndOrderFront(nil)
        NSApplication.shared.activate(ignoringOtherApps:true);write("preview-request.json",["id":UUID().uuidString,"at":ISO8601DateFormatter().string(from:Date())]);refreshPreview()
    }
    func closePreview(){preview?.orderOut(nil);preview=nil;previewImage=nil;previewLabel=nil;previewVersion=""}
    func refreshPreview(){guard preview?.isVisible==true else{closePreview();return};let en=isEnglish(),state=mode["spacePreview"] as? [String:Any] ?? [:],path=state["imagePath"] as? String ?? "",stamp=state["at"] as? Double ?? 0,age=Date().timeIntervalSince1970*1000-stamp
        if age<3000 && !path.isEmpty {if path != previewVersion{previewImage?.image=NSImage(contentsOfFile:path);previewVersion=path};previewLabel?.stringValue=en ? "Read-only Space window · Press Escape or click the pet again to hide" : "只读 Space 窗口 · Escape 或再次点击桌宠收起"}
        else {previewImage?.image=nil;previewVersion="";previewLabel?.stringValue=state["error"] as? String ?? (en ? "Waiting for a new window frame; screen recording permission required. Preview does not forward input" : "等待新的窗口画面；需要屏幕录制权限。预览不转发输入")}
    }
    func showBubble(_ text:String){bubble?.orderOut(nil);guard let pet=panel else{return};let dark=mode["bubbleDark"] as? Bool ?? true,screen=NSScreen.screens.first(where:{$0.frame.intersects(pet.frame)}) ?? NSScreen.main,visible=screen?.visibleFrame ?? pet.frame,bubbleRect=NSRect(x:min(max(pet.frame.midX-150,visible.minX+8),visible.maxX-308),y:min(max(pet.frame.maxY+10,visible.minY+8),visible.maxY-88),width:300,height:80),window=NSPanel(contentRect:bubbleRect,styleMask:[.borderless,.nonactivatingPanel],backing:.buffered,defer:false);window.level = .floating;window.collectionBehavior=[.canJoinAllSpaces,.fullScreenAuxiliary];window.backgroundColor=dark ? .windowBackgroundColor:.white;window.appearance=NSAppearance(named:dark ? .darkAqua:.aqua);window.hasShadow=true
        let button=NSButton(title:text,target:self,action:#selector(bubbleClick));button.frame=NSRect(x:10,y:8,width:280,height:64);button.isBordered=false;button.lineBreakMode = .byWordWrapping;button.font = .systemFont(ofSize:13);window.contentView=button;bubble=window;window.orderFrontRegardless()
    }
    @objc func bubbleClick(){bubble?.orderOut(nil);bubble=nil;openChat()}
    func configurationMenu(_ event:NSEvent){
        pendingClick?.cancel()
        if let cap=capsule,cap.isVisible { dismissCapsule(); return }
        guard let pet=panel else{return}
        let dark=mode["bubbleDark"] as? Bool ?? true
        let screen=NSScreen.screens.first(where:{$0.frame.intersects(pet.frame)}) ?? NSScreen.main
        let visible=screen?.visibleFrame ?? pet.frame
        let width:CGFloat=320,height:CGFloat=46
        let onLeft=pet.frame.minX-width-10>=visible.minX
        let x=onLeft ? pet.frame.minX-width-10:min(pet.frame.maxX+10,visible.maxX-width)
        let y=max(visible.minY+8,min(pet.frame.midY-height/2,visible.maxY-height-8))
        let target=NSRect(x:x,y:y,width:width,height:height)
        let win:CapsulePanel
        if let existing=capsule { win=existing }
        else {
            win=CapsulePanel(contentRect:target,styleMask:[.borderless,.nonactivatingPanel],backing:.buffered,defer:false)
            win.isOpaque=false;win.backgroundColor = .clear;win.hasShadow=true;win.level = .floating
            win.collectionBehavior=[.canJoinAllSpaces,.fullScreenAuxiliary];win.isReleasedWhenClosed=false;win.delegate=self
            win.dismissHandler={[weak self] in self?.dismissCapsule()}
            let box=NSView(frame:NSRect(origin:.zero,size:target.size));box.wantsLayer=true;box.layer?.cornerRadius=23;box.layer?.borderWidth=1
            let tv=CapsuleTextView(frame:NSRect(x:16,y:11,width:width-56,height:24))
            tv.drawsBackground=false;tv.isRichText=false;tv.font = .systemFont(ofSize:13.5);tv.textContainerInset=NSSize(width:0,height:2)
            tv.autoresizingMask=[.width,.height]
            tv.onSubmit={[weak self] text in self?.submitCapsuleInput(text)}
            tv.onEscape={[weak self] in self?.dismissCapsule()}
            tv.onDraftChange={[weak self] text in self?.handleLocalDraftChanged(text)}
            let voiceBtn=NSButton(frame:NSRect(x:width-38,y:9,width:28,height:28))
            voiceBtn.bezelStyle = .regularSquare;voiceBtn.isBordered=false;voiceBtn.wantsLayer=true;voiceBtn.layer?.cornerRadius=14
            voiceBtn.autoresizingMask=[.minXMargin,.minYMargin,.maxYMargin]
            voiceBtn.target=self;voiceBtn.action=#selector(toggleCapsuleVoice)
            box.addSubview(tv);box.addSubview(voiceBtn);win.contentView=box;capsule=win;capsuleText=tv;capsuleVoiceButton=voiceBtn
        }
        if let layer=win.contentView?.layer {
            layer.backgroundColor=(dark ? NSColor(calibratedWhite:0.12,alpha:0.96):NSColor(calibratedWhite:1.0,alpha:0.98)).cgColor
            layer.borderColor=(dark ? NSColor(calibratedWhite:1.0,alpha:0.14):NSColor(calibratedWhite:0.1,alpha:0.14)).cgColor
        }
        capsuleText?.textColor=dark ? .white : .black
        setCapsuleDraftProgrammatically(sharedDraftText)
        refreshCapsuleVoiceAppearance()
        let start=NSRect(x:target.minX+(onLeft ? 8:-8),y:target.minY-4,width:target.width,height:target.height)
        win.alphaValue=0;win.setFrame(start,display:true);win.makeKeyAndOrderFront(nil)
        NSApplication.shared.activate(ignoringOtherApps:true)
        if let tv=capsuleText { win.makeFirstResponder(tv) }
        NSAnimationContext.runAnimationGroup{ctx in ctx.duration=0.18;ctx.timingFunction=CAMediaTimingFunction(name:.easeOut);win.animator().alphaValue=1;win.animator().setFrame(target,display:true)}
    }
    func refreshCapsuleVoiceAppearance(){
        guard let btn=capsuleVoiceButton else{return}
        let dark=mode["bubbleDark"] as? Bool ?? true,en=isEnglish()
        btn.isEnabled = !voiceTranscribing
        let active=voiceRecording || remoteVoiceActive
        if active {
            btn.toolTip=en ? "Stop voice input" : "停止语音输入"
            btn.layer?.backgroundColor=NSColor(calibratedRed:0.88,green:0.24,blue:0.24,alpha:0.92).cgColor
            btn.contentTintColor = .white
        } else if voiceTranscribing {
            btn.toolTip=en ? "Transcribing..." : "正在转写…"
            btn.layer?.backgroundColor=(dark ? NSColor(calibratedWhite:1.0,alpha:0.08):NSColor(calibratedWhite:0.0,alpha:0.06)).cgColor
            btn.contentTintColor=dark ? .secondaryLabelColor : .secondaryLabelColor
        } else {
            btn.toolTip=en ? "Voice input" : "语音输入"
            btn.layer?.backgroundColor=(dark ? NSColor(calibratedWhite:1.0,alpha:0.08):NSColor(calibratedWhite:0.0,alpha:0.06)).cgColor
            btn.contentTintColor=dark ? NSColor(calibratedWhite:0.9,alpha:0.92):NSColor(calibratedWhite:0.18,alpha:0.92)
        }
        if #available(macOS 11.0, *) {
            let symbol=active ? "stop.fill" : (voiceTranscribing ? "ellipsis" : "mic.fill")
            btn.image=NSImage(systemSymbolName:symbol,accessibilityDescription:btn.toolTip)
            btn.title=btn.image==nil ? (active ? "■" : "🎙") : ""
        } else {
            btn.title=active ? "■" : (voiceTranscribing ? "…" : "🎙")
        }
    }
    func syncListeningVisualState(){
        let exprName=((mode["expression"] as? [String:Any])?["name"] as? String) ?? "neutral"
        let nextListening=voiceRecording || remoteVoiceActive || exprName=="listening"
        if imageView?.listening != nextListening {
            imageView?.listening=nextListening
            imageView?.needsDisplay=true
        }
    }
    func setCapsuleDraftProgrammatically(_ text:String){
        sharedDraftText=text
        guard let tv=capsuleText,tv.string != text else{return}
        tv.suppressDraftNotification=true
        tv.string=text
        tv.suppressDraftNotification=false
        tv.didChangeText()
    }
    func handleLocalDraftChanged(_ text:String){
        let normalized=String(text.replacingOccurrences(of:"\r\n",with:"\n").prefix(16000))
        sharedDraftText=normalized
        write("pet-draft.json",["id":UUID().uuidString,"text":normalized,"at":ISO8601DateFormatter().string(from:Date())])
    }
    func writePetVoiceState(_ origin:String,_ active:Bool,_ phase:String,_ err:String,_ cmdRev:Int){
        write("pet-voice-state.json",["eventId":UUID().uuidString,"origin":origin,"active":active,"phase":phase,"error":err,"sessionId":voiceSessionId,"cmdRev":cmdRev,"at":ISO8601DateFormatter().string(from:Date())])
    }
    @objc func toggleCapsuleVoice(){
        if voiceTranscribing { return }
        if voiceRecording || remoteVoiceActive {
            finishCapsuleVoiceRecording(origin:"pet",cmdRev:lastRemoteVoiceRev)
            return
        }
        isRequestingMicPermission=true
        AVCaptureDevice.requestAccess(for:.audio){[weak self] granted in
            DispatchQueue.main.async{MainActor.assumeIsolated{
                guard let self else{return}
                self.isRequestingMicPermission=false
                guard granted else{
                    self.capsuleVoiceButton?.toolTip=self.isEnglish() ? "Microphone permission required" : "需要麦克风权限"
                    self.writePetVoiceState("pet",false,"error","Microphone permission required",self.lastRemoteVoiceRev)
                    return
                }
                self.startCapsuleVoiceRecording(origin:"pet",sessionId:"",cmdRev:self.lastRemoteVoiceRev)
            }}
        }
    }
    func startCapsuleVoiceRecording(origin:String="pet",sessionId:String="",cmdRev:Int = -1){
        let rec=voiceRecorder ?? PetVoiceRecorder()
        voiceRecorder=rec
        do {
            try rec.start()
            voiceRecording=true;voiceTranscribing=false;voiceStopping=false
            voiceSessionId=sessionId.isEmpty ? UUID().uuidString : sessionId
            voiceSeq=0;voiceLastAppliedSeq = -1
            voiceSegStartBytes=0;voiceLastSentBytes=0;voiceLastReqTime=ProcessInfo.processInfo.systemUptime
            voicePendingId="";voicePendingWav="";voicePendingTailWavName=""
            voiceAnchorStart=(capsuleText?.string as NSString?)?.length ?? 0
            voiceAnchorLen=0;voiceAnchorText=""
            syncListeningVisualState()
            refreshCapsuleVoiceAppearance()
            writePetVoiceState(origin,true,"recording","",cmdRev)
        } catch {
            voiceRecording=false
            remoteVoiceActive=false
            syncListeningVisualState()
            refreshCapsuleVoiceAppearance()
            writePetVoiceState(origin,false,"error",error.localizedDescription,cmdRev)
        }
    }
    func dispatchVoiceRequest(wavName:String,commit:Bool){
        let id=UUID().uuidString
        voiceSeq+=1
        voicePendingId=id;voicePendingWav=directory+"/"+wavName
        voiceLastReqTime=ProcessInfo.processInfo.systemUptime
        write("pet-voice-req.json",["id":id,"sessionId":voiceSessionId,"seq":voiceSeq,"wavName":wavName,"final":commit,"commit":commit,"at":ISO8601DateFormatter().string(from:Date())])
    }
    func applyVoiceOverlayText(_ spoken:String,commit:Bool,syncedDraft:String?=nil){
        if let synced=syncedDraft {
            setCapsuleDraftProgrammatically(synced)
            if commit { voiceAnchorStart=(synced as NSString).length;voiceAnchorLen=0;voiceAnchorText="" }
            return
        }
        guard let tv=capsuleText else{return}
        let text=spoken.trimmingCharacters(in:.whitespacesAndNewlines)
        let cur=tv.string as NSString
        if text.isEmpty {
            if commit { voiceAnchorStart=cur.length;voiceAnchorLen=0;voiceAnchorText="" }
            return
        }
        let matchesSpan=voiceAnchorLen>0 && voiceAnchorStart>=0 && voiceAnchorStart+voiceAnchorLen<=cur.length && cur.substring(with:NSRange(location:voiceAnchorStart,length:voiceAnchorLen))==voiceAnchorText
        let anchor:Int
        let next:String
        if matchesSpan {
            anchor=voiceAnchorStart
            next=cur.replacingCharacters(in:NSRange(location:voiceAnchorStart,length:voiceAnchorLen),with:text)
        } else {
            let needsSep=cur.length>0 && !tv.string.hasSuffix(" ") && !tv.string.hasSuffix("\n")
            anchor=cur.length+(needsSep ? 1:0)
            next=tv.string+(needsSep ? " ":"")+text
        }
        tv.suppressDraftNotification=true
        tv.string=next
        tv.suppressDraftNotification=false
        sharedDraftText=next
        let nsText=text as NSString
        if commit {
            voiceAnchorStart=anchor+nsText.length;voiceAnchorLen=0;voiceAnchorText=""
        } else {
            voiceAnchorStart=anchor;voiceAnchorLen=nsText.length;voiceAnchorText=text
        }
        tv.didChangeText()
    }
    func finishCapsuleVoiceRecording(origin:String="pet",cmdRev:Int = -1){
        voiceRecording=false;remoteVoiceActive=false
        syncListeningVisualState()
        guard let rec=voiceRecorder else{
            voiceStopping=false;voiceTranscribing=false;voiceAnchorLen=0;voiceAnchorText=""
            refreshCapsuleVoiceAppearance()
            writePetVoiceState(origin,false,"idle","",cmdRev)
            return
        }
        voiceStopping=true
        let wavName="pet-voice-"+UUID().uuidString+".wav"
        let wavPath=directory+"/"+wavName
        let snap=rec.hasSpeechSince(voiceSegStartBytes) ? rec.stopAndSnapshotWav(fromByteOffset:voiceSegStartBytes,to:wavPath) : (ok:false,endBytes:voiceSegStartBytes)
        if !snap.ok { rec.stop() }
        if !voicePendingId.isEmpty {
            if snap.ok { voicePendingTailWavName=wavName }
            voiceTranscribing=true;refreshCapsuleVoiceAppearance()
            writePetVoiceState(origin,false,"transcribing","",cmdRev)
            return
        }
        if snap.ok {
            voiceTranscribing=true;refreshCapsuleVoiceAppearance()
            writePetVoiceState(origin,false,"transcribing","",cmdRev)
            dispatchVoiceRequest(wavName:wavName,commit:true)
        } else {
            voiceStopping=false;voiceTranscribing=false
            voiceAnchorLen=0;voiceAnchorText=""
            refreshCapsuleVoiceAppearance()
            writePetVoiceState(origin,false,"idle","",cmdRev)
        }
    }
    func pollCapsuleVoiceResult(){
        if !voicePendingId.isEmpty {
            let res=read("pet-voice-res.json")
            guard (res["id"] as? String)==voicePendingId else{return}
            voicePendingId=""
            if !voicePendingWav.isEmpty {try? FileManager.default.removeItem(atPath:voicePendingWav);voicePendingWav=""}
            let seq=(res["seq"] as? Int) ?? voiceSeq
            let commit=(res["commit"] as? Bool)==true || (voiceStopping && voicePendingTailWavName.isEmpty)
            let syncedDraft=res["draft"] as? String
            if res["ok"] as? Bool==true {
                if seq>=voiceLastAppliedSeq {
                    voiceLastAppliedSeq=seq
                    applyVoiceOverlayText(res["text"] as? String ?? "",commit:commit,syncedDraft:syncedDraft)
                }
            } else if let err=res["error"] as? String,!err.isEmpty {
                capsuleVoiceButton?.toolTip=err
                writePetVoiceState("pet",false,"error",err,lastRemoteVoiceRev)
            }
            if voiceStopping {
                if !voicePendingTailWavName.isEmpty {
                    let nextWav=voicePendingTailWavName;voicePendingTailWavName=""
                    dispatchVoiceRequest(wavName:nextWav,commit:true)
                    return
                }
                voiceStopping=false;voiceTranscribing=false;syncListeningVisualState();refreshCapsuleVoiceAppearance()
                writePetVoiceState("pet",false,"idle","",lastRemoteVoiceRev)
            }
            return
        }
        guard voiceRecording,let rec=voiceRecorder,rec.hasSpeechSince(voiceSegStartBytes) else{return}
        let now=ProcessInfo.processInfo.systemUptime
        let total=rec.totalBytes
        let silence=now-rec.latestSpeechTime
        let elapsed=now-voiceLastReqTime
        let shouldCommit=silence>=0.85 || (total-voiceSegStartBytes)>=16000*2*15
        let shouldPartial = !shouldCommit && (total-voiceLastSentBytes)>=16000 && elapsed>=0.85
        guard shouldCommit || shouldPartial else{return}
        let wavName="pet-voice-"+UUID().uuidString+".wav"
        let snap=rec.snapshotWav(fromByteOffset:voiceSegStartBytes,to:directory+"/"+wavName)
        guard snap.ok else{return}
        if shouldCommit { voiceSegStartBytes=snap.endBytes;voiceLastSentBytes=snap.endBytes }
        else { voiceLastSentBytes=snap.endBytes }
        dispatchVoiceRequest(wavName:wavName,commit:shouldCommit)
    }
    func cleanupVoiceState(){
        voiceRecorder?.stop()
        voiceRecording=false;remoteVoiceActive=false;voiceTranscribing=false;voiceStopping=false;voicePendingId="";voiceAnchorLen=0;voiceAnchorText=""
        if !voicePendingWav.isEmpty {try? FileManager.default.removeItem(atPath:voicePendingWav);voicePendingWav=""}
        if !voicePendingTailWavName.isEmpty {try? FileManager.default.removeItem(atPath:directory+"/"+voicePendingTailWavName);voicePendingTailWavName=""}
        syncListeningVisualState()
        refreshCapsuleVoiceAppearance()
    }
    func dismissCapsule(){
        guard let win=capsule,win.isVisible else{return}
        let end=NSRect(x:win.frame.minX,y:win.frame.minY-4,width:win.frame.width,height:win.frame.height)
        NSAnimationContext.runAnimationGroup({ctx in ctx.duration=0.13;ctx.timingFunction=CAMediaTimingFunction(name:.easeIn);win.animator().alphaValue=0;win.animator().setFrame(end,display:true)},completionHandler:{win.orderOut(nil)})
    }
    func windowDidResignKey(_ notification:Notification){
        if isRequestingMicPermission { return }
        if let win=capsule,notification.object as AnyObject? === win { dismissCapsule() }
    }
    func submitCapsuleInput(_ text:String){
        dismissCapsule()
        let trimmed=String(text.prefix(16000));if trimmed.isEmpty{return}
        setCapsuleDraftProgrammatically("")
        submittedInputs.append(["id":UUID().uuidString,"text":trimmed,"at":ISO8601DateFormatter().string(from:Date())])
        if submittedInputs.count>32 { submittedInputs.removeFirst(submittedInputs.count-32) }
        if let data=try? JSONSerialization.data(withJSONObject:submittedInputs){try? data.write(to:URL(fileURLWithPath:directory+"/pet-inputs.json"),options:.atomic)}
    }
    func tick(){
        if kill(owner,0) != 0 || FileManager.default.fileExists(atPath:directory+"/stop"){NSApplication.shared.terminate(nil);return}
        pollCapsuleVoiceResult()
        refreshSize();mode=read("mode.json");NSApplication.shared.appearance=NSAppearance(named:mode["bubbleDark"] as? Bool==false ? .aqua:.darkAqua);if mode["cu"] as? Bool != true{closePreview()};if mode["companion"] as? Bool != true{bubble?.orderOut(nil);bubble=nil};let reader=(mode["readerUntil"] as? Double ?? 0)>Date().timeIntervalSince1970*1000
        if let v=mode["voice"] as? [String:Any],let rev=v["rev"] as? Int,rev>lastRemoteVoiceRev {
            lastRemoteVoiceRev=rev
            let nextActive=(v["active"] as? Bool)==true
            let nextSrc=(v["source"] as? String) ?? ""
            let nextSid=(v["sessionId"] as? String) ?? ""
            remoteVoiceActive=nextActive
            if nextActive {
                if nextSrc=="pet-native" && !voiceRecording {
                    AVCaptureDevice.requestAccess(for:.audio){[weak self] granted in
                        DispatchQueue.main.async{MainActor.assumeIsolated{
                            guard let self else{return}
                            if granted { self.startCapsuleVoiceRecording(origin:"host",sessionId:nextSid,cmdRev:rev) }
                            else { self.remoteVoiceActive=false;self.syncListeningVisualState();self.refreshCapsuleVoiceAppearance();self.writePetVoiceState("host",false,"error","Microphone permission required",rev) }
                        }}
                    }
                } else {
                    syncListeningVisualState();refreshCapsuleVoiceAppearance()
                }
            } else {
                if voiceRecording { finishCapsuleVoiceRecording(origin:"host",cmdRev:rev) }
                else { syncListeningVisualState();refreshCapsuleVoiceAppearance() }
            }
        }
        if let d=mode["draft"] as? [String:Any],let rev=d["rev"] as? Int,rev>lastRemoteDraftRev {
            lastRemoteDraftRev=rev
            let nextDraft=(d["text"] as? String) ?? ""
            let nextSrc=(d["source"] as? String) ?? ""
            if nextSrc != "pet" { setCapsuleDraftProgrammatically(nextDraft) }
            else { sharedDraftText=nextDraft }
        }
        syncListeningVisualState()
        let outlined=mode["cu"] as? Bool==true && preview==nil;if imageView?.outlined != outlined{imageView?.outlined=outlined;imageView?.needsDisplay=true}
        if preview != nil{refreshPreview()}
        if mode["companion"] as? Bool==true,let data=try? Data(contentsOf:URL(fileURLWithPath:directory+"/notifications.json")),let notices=try? JSONSerialization.jsonObject(with:data) as? [[String:Any]],let notice=notices.last,let id=notice["id"] as? String,id != lastNotice {lastNotice=id;if !reader,let text=notice["bubble"] as? String{showBubble(text)}}
        if reader{bubble?.orderOut(nil);bubble=nil}
        if let bubble=bubble{let dark=mode["bubbleDark"] as? Bool ?? true;bubble.appearance=NSAppearance(named:dark ? .darkAqua:.aqua);bubble.backgroundColor=dark ? .windowBackgroundColor:.white}
        let rect=panel?.frame ?? .zero,idle=CGEventSource.secondsSinceLastEventType(.hidSystemState,eventType:.mouseMoved),keyIdle=CGEventSource.secondsSinceLastEventType(.hidSystemState,eventType:.keyDown)
        let session=CGSessionCopyCurrentDictionary() as? [String:Any],active=session?[kCGSessionOnConsoleKey as String] as? Bool==true && NSWorkspace.shared.frontmostApplication?.bundleIdentifier != "com.apple.loginwindow",idleMs=min(idle,keyIdle)*1000
        write("status.json",["pid":ProcessInfo.processInfo.processIdentifier,"utc":ISO8601DateFormatter().string(from:Date()),"bounds":["x":rect.minX,"y":rect.minY,"width":rect.width,"height":rect.height],"companion":mode["companion"] as? Bool ?? false,"cu":mode["cu"] as? Bool ?? false,"outline_active":imageView?.outlined ?? false,"size_multiplier":sizeMultiplier,"paint_bounds":["x":imageView?.spriteRect.minX ?? 0,"y":imageView?.spriteRect.minY ?? 0,"width":imageView?.spriteRect.width ?? 0,"height":imageView?.spriteRect.height ?? 0],"outline_renderer":"alpha-contour-wave","outline_cycle_ms":3000,"outline_rendered_frames":imageView?.renderedFrames ?? 0,"viewer_expanded":preview != nil,"input_forwarding":false,"reader_focused":reader,"input_idle_ms":idleMs.isFinite ? min(idleMs,86400000):0,"user_desktop_active":active,"bubble_visible":bubble != nil,"bubble_dark":mode["bubbleDark"] as? Bool ?? true,"notification_last_id":lastNotice,"notification_count":0])
    }
    func applicationWillTerminate(_ notification:Notification){cleanupVoiceState();timer?.invalidate();animationTimer?.invalidate();pendingClick?.cancel();closePreview();capsule?.orderOut(nil);bubble?.orderOut(nil);panel?.orderOut(nil)}
}
@main @MainActor struct MacPet {static func main(){let app=NSApplication.shared,host=PetHost();app.setActivationPolicy(.accessory);app.delegate=host;withExtendedLifetime(host){app.run()}}}
