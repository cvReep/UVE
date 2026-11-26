// Remotion entry used by the server renderer. The editor's Player imports
// CutComposition directly, so preview and export share every line of layout code.
import React from 'react';
import {Composition, registerRoot} from 'remotion';
import {CutComposition} from './Composition';
import type {RenderInput} from '../shared/types';
import {cutDuration} from '../shared/timeline';

const Root: React.FC = () => (
  <Composition
    id="UVE"
    component={CutComposition as unknown as React.FC<Record<string, unknown>>}
    width={1080}
    height={1920}
    fps={30}
    durationInFrames={30}
    defaultProps={{} as Record<string, unknown>}
    calculateMetadata={({props}) => {
      const p = props as unknown as RenderInput;
      const fps = p.cut.settings.fps;
      return {
        width: p.cut.settings.width,
        height: p.cut.settings.height,
        fps,
        durationInFrames: Math.max(1, Math.round(cutDuration(p.cut, false) * fps)),
      };
    }}
  />
);

registerRoot(Root);
