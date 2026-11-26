import React, {forwardRef, useMemo} from 'react';
import {Player, type PlayerRef} from '@remotion/player';
import {CutComposition} from '../../remotion/Composition';
import type {Asset, Cut, RenderAsset, RenderInput, Transcript, Platform} from '../../shared/types';
import {deriveWords} from '../../shared/captions';
import {cutDuration} from '../../shared/timeline';

export function previewAsset(a: Asset): RenderAsset {
  return {id: a.id, url: a.proxyUrl ?? a.url, width: a.width, height: a.height, duration: a.duration, hasAudio: a.hasAudio, kind: a.kind, enhancedAudioUrl: a.enhancedAudioUrl};
}

export function usePreviewInput(cut: Cut | null, assets: Record<string, Asset>, transcripts: Record<string, Transcript | null>, opts: {placeholders?: boolean; safeZones?: Platform | null} = {}): RenderInput | null {
  return useMemo(() => {
    if (!cut) return null;
    const map: Record<string, RenderAsset> = {};
    for (const t of cut.tracks) for (const it of t.items) if ('assetId' in it && assets[it.assetId]) map[it.assetId] = previewAsset(assets[it.assetId]);
    return {cut, assets: map, words: deriveWords(cut, transcripts), fontBaseUrl: '/fonts', showPlaceholders: opts.placeholders ?? true, safeZones: opts.safeZones ?? null};
  }, [cut, assets, transcripts, opts.placeholders, opts.safeZones]);
}

export const PreviewPlayer = forwardRef<PlayerRef, {input: RenderInput; maxHeight: number; maxWidth?: number; controls?: boolean; loop?: boolean; autoPlay?: boolean; clickToPlay?: boolean}>(
  function PreviewPlayer({input, maxHeight, maxWidth, controls, loop, autoPlay, clickToPlay = true}, ref) {
    const {width, height, fps} = input.cut.settings;
    const frames = Math.max(1, Math.round(cutDuration(input.cut, false) * fps));
    const scale = Math.min(maxHeight / height, (maxWidth ?? 99999) / width);
    return (
      <div style={{width: width * scale, height: height * scale, boxShadow: '0 20px 60px rgba(0,0,0,.6)', borderRadius: 6, overflow: 'hidden', background: '#000'}}>
        <Player
          ref={ref}
          component={CutComposition as unknown as React.FC<Record<string, unknown>>}
          inputProps={input as unknown as Record<string, unknown>}
          durationInFrames={frames}
          compositionWidth={width}
          compositionHeight={height}
          fps={fps}
          style={{width: '100%', height: '100%'}}
          controls={controls}
          loop={loop}
          autoPlay={autoPlay}
          clickToPlay={clickToPlay}
          spaceKeyToPlayOrPause={false}
          acknowledgeRemotionLicense
          numberOfSharedAudioTags={8}
          bufferStateDelayInMilliseconds={250}
        />
      </div>
    );
  },
);
