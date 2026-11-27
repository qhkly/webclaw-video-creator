import { create } from 'zustand';
import { getInitialLocale, translateUi, type Locale } from '../locale';
import type { Aspect } from '../constants/aspect';
import type { AsrSettings, CaptionSettings, CreatorSettings, SceneTemplate, VideoScene, VoiceEngine } from '../types';

export const DEFAULT_ASR: AsrSettings = {
  provider: 'auto',
  baseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  model: 'whisper-1',
  language: '',
  whisperBin: '',
  whisperModel: '',
};

const templates: SceneTemplate[] = ['TitleSlide', 'BulletPoints', 'BigStat', 'Quote'];

const defaultScenes: VideoScene[] = [
  {
    id: crypto.randomUUID(),
    title: '技术视频生成工具',
    text: '从脚本到可发布视频',
    narration: '这个工具会把脚本拆成场景，生成配音，并使用程序化模板渲染技术视频。',
    template: 'TitleSlide',
    duration: 5,
    props: {
      kicker: 'WEBCLAW',
      title: 'Video Creator',
      subtitle: 'Tauri + Remotion + Edge TTS',
      bgColor: '#0f172a',
    },
  },
  {
    id: crypto.randomUUID(),
    title: '核心流程',
    text: '脚本 -> 场景 -> 配音 -> 渲染 -> 合成',
    narration: '核心流程分为五步：输入脚本、拆分场景、生成配音、渲染画面，最后合成音视频。',
    template: 'BulletPoints',
    duration: 8,
    props: {
      title: '核心流程',
      bullets: ['脚本拆分', 'Edge TTS 配音', 'Remotion 模板渲染', 'FFmpeg 合成'],
      bgColor: '#0b1220',
    },
  },
  {
    id: crypto.randomUUID(),
    title: '效率提升',
    text: '相比手动剪辑，整体效率提升约五倍。',
    narration: '相比手动剪辑，整体效率提升约五倍。',
    template: 'BigStat',
    duration: 4,
    props: {
      stat: '5×',
      label: '相比手动剪辑的效率提升',
      bgColor: '#134e4a',
    },
  },
];

const localizeDemoValue = (value: unknown, locale: Locale): unknown => {
  if (typeof value === 'string') return translateUi(locale, value);
  if (Array.isArray(value)) return value.map(item => localizeDemoValue(item, locale));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, localizeDemoValue(item, locale)]));
  return value;
};
const defaultVoice = (locale: Locale) => locale === 'en-US' ? 'en-US-GuyNeural' : 'zh-CN-YunxiNeural';
const demoScenes: Record<Locale, VideoScene[]> = {
  'zh-CN': defaultScenes,
  'en-US': localizeDemoValue(defaultScenes, 'en-US') as VideoScene[],
};

interface VideoStore {
  scenes: VideoScene[];
  currentProjectId: string | null;
  currentProjectDir: string | null;
  currentProjectModifiedMs: number;
  projectRevision: number;
  savedProjectRevision: number;
  activePage: 'agent' | 'cutter' | 'script' | 'scenes' | 'preview' | 'export' | 'settings';
  aspect: Aspect;
  voice: string;
  engine: VoiceEngine;
  settings: CreatorSettings;
  captions: CaptionSettings;
  setActivePage: (page: VideoStore['activePage']) => void;
  setAspect: (aspect: Aspect) => void;
  setVoice: (voice: string) => void;
  setEngine: (engine: VoiceEngine) => void;
  setSettings: (settings: CreatorSettings) => void;
  updateCaptionSettings: (patch: Partial<CaptionSettings>) => void;
  setScenes: (scenes: VideoScene[]) => void;
  localizeDemo: (locale: Locale) => void;
  loadProject: (projectId: string, projectDir: string, scenes: VideoScene[], modifiedMs?: number) => void;
  markProjectSaved: (revision: number, modifiedMs: number) => void;
  updateScene: (id: string, patch: Partial<VideoScene>) => void;
  moveScene: (id: string, direction: -1 | 1) => void;
  splitScript: (script: string) => void;
}

export const useVideoStore = create<VideoStore>((set) => ({
  scenes: demoScenes[getInitialLocale()],
  currentProjectId: null,
  currentProjectDir: null,
  currentProjectModifiedMs: 0,
  projectRevision: 0,
  savedProjectRevision: 0,
  activePage: 'agent',
  aspect: '16:9',
  voice: defaultVoice(getInitialLocale()),
  engine: 'edge',
  captions: {
    enabled: true,
    position: 'bottom',
    fontSize: 54,
    activeColor: '#facc15',
    inactiveColor: '#ffffff',
  },
  settings: {
    pexelsApiKey: '',
    llm: {
      provider: 'claude-cli',
      baseUrl: '',
      model: '',
    },
    defaults: {
      voice: defaultVoice(getInitialLocale()),
      aspect: '16:9',
      resolution: '1080p',
    },
    captions: {
      enabled: true,
      position: 'bottom',
      fontSize: 54,
      activeColor: '#facc15',
      inactiveColor: '#ffffff',
    },
    asr: DEFAULT_ASR,
  },
  setActivePage: (activePage) => set({ activePage }),
  setAspect: (aspect) => set({ aspect }),
  setVoice: (voice) => set({ voice }),
  setEngine: (engine) => set({ engine }),
  setSettings: (settings) =>
    set({
      settings: { ...settings, asr: { ...DEFAULT_ASR, ...settings.asr } },
      voice: settings.defaults.voice,
      aspect: settings.defaults.aspect,
      captions: settings.captions,
    }),
  updateCaptionSettings: (patch) =>
    set((state) => {
      const captions = { ...state.captions, ...patch };
      return {
        captions,
        settings: {
          ...state.settings,
          captions,
        },
      };
    }),
  localizeDemo: (locale) =>
    set((state) => !state.currentProjectId && (state.scenes === demoScenes['zh-CN'] || state.scenes === demoScenes['en-US'])
      ? { scenes: demoScenes[locale] }
      : state),
  setScenes: (scenes) =>
    set((state) => ({
      scenes,
      projectRevision: state.currentProjectId ? state.projectRevision + 1 : state.projectRevision,
    })),
  loadProject: (currentProjectId, currentProjectDir, scenes, currentProjectModifiedMs = 0) =>
    set({
      currentProjectId,
      currentProjectDir,
      currentProjectModifiedMs,
      scenes,
      projectRevision: 0,
      savedProjectRevision: 0,
    }),
  markProjectSaved: (revision, currentProjectModifiedMs) =>
    set((state) =>
      state.projectRevision === revision
        ? { savedProjectRevision: revision, currentProjectModifiedMs }
        : { currentProjectModifiedMs },
    ),
  updateScene: (id, patch) =>
    set((state) => ({
      scenes: state.scenes.map((scene) => (scene.id === id ? { ...scene, ...patch } : scene)),
      projectRevision: state.currentProjectId ? state.projectRevision + 1 : state.projectRevision,
    })),
  moveScene: (id, direction) =>
    set((state) => {
      const index = state.scenes.findIndex((scene) => scene.id === id);
      const nextIndex = index + direction;
      if (index < 0 || nextIndex < 0 || nextIndex >= state.scenes.length) {
        return state;
      }
      const scenes = [...state.scenes];
      const [scene] = scenes.splice(index, 1);
      scenes.splice(nextIndex, 0, scene);
      return {
        scenes,
        projectRevision: state.currentProjectId ? state.projectRevision + 1 : state.projectRevision,
      };
    }),
  splitScript: (script) =>
    set((state) => ({
      scenes: script
        .split(/\n\s*\n/)
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part, index) => {
          const template = templates[Math.min(index, templates.length - 1)];
          const title = part.split('\n')[0].slice(0, 36) || `Scene ${index + 1}`;
          return {
            id: crypto.randomUUID(),
            title,
            text: part,
            narration: part.replace(/\n+/g, ' '),
            template,
            duration: Math.max(5, Math.ceil(part.length / 28)),
            props:
              template === 'BigStat'
                ? { stat: '5×', label: title, bgColor: '#134e4a' }
                : template === 'Quote'
                  ? { quote: part, author: 'WebClaw', bgColor: '#0a0f1c' }
                : template === 'BulletPoints'
                  ? { title, bullets: part.split(/[。！？\n]/).filter(Boolean).slice(0, 4), bgColor: '#0b1220' }
                  : { kicker: 'WEBCLAW', title, subtitle: part.slice(title.length).trim(), bgColor: '#0f172a' },
          };
        }),
      projectRevision: state.currentProjectId ? state.projectRevision + 1 : state.projectRevision,
    })),
}));
