import { Player, type PlayerRef } from '@remotion/player';
import {
  ArrowDown,
  ArrowUp,
  Clock3,
  Code2,
  Copy,
  Hash,
  Image,
  Layers3,
  List,
  ListPlus,
  Pause,
  Play,
  Quote,
  Search,
  Sparkles,
  Trash2,
  Type,
  Volume2,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type SyntheticEvent } from 'react';
import { VideoComposition } from '../../remotion/src/VideoComposition';
import SceneVisual from '../components/SceneVisual';
import { templateLabels, templates } from '../components/TemplateSelector';
import { ASPECT_CSS, ASPECT_DIMENSIONS } from '../constants/aspect';
import { fetchAssets, generateTts } from '../lib/tauri-bridge';
import { useVideoStore } from '../store/useVideoStore';
import { useI18n } from '../i18n';
import type { AssetCandidate, SceneTemplate } from '../types';

const TEMPLATE_ICONS = {
  TitleSlide: Type,
  BulletPoints: List,
  BigStat: Hash,
  Quote,
  CodeExplainer: Code2,
  ImageFrame: Image,
  CTA: Sparkles,
};

export default function SceneManager() {
  const scenes = useVideoStore((state) => state.scenes);
  const currentProjectId = useVideoStore((state) => state.currentProjectId);
  const aspect = useVideoStore((state) => state.aspect);
  const voice = useVideoStore((state) => state.voice);
  const engine = useVideoStore((state) => state.engine);
  const settings = useVideoStore((state) => state.settings);
  const captions = useVideoStore((state) => state.captions);
  const setScenes = useVideoStore((state) => state.setScenes);
  const updateScene = useVideoStore((state) => state.updateScene);
  const moveScene = useVideoStore((state) => state.moveScene);
  const { t, tr } = useI18n();
  const playerRef = useRef<PlayerRef>(null);
  const [selectedId, setSelectedId] = useState(() => scenes[0]?.id ?? '');
  const [advanced, setAdvanced] = useState(false);
  const [isScenePlaying, setIsScenePlaying] = useState(false);
  const [currentFrame, setCurrentFrame] = useState(0);
  const [assetQuery, setAssetQuery] = useState('');
  const [assetCandidates, setAssetCandidates] = useState<AssetCandidate[]>([]);
  const [assetStatus, setAssetStatus] = useState('');
  const selectedScene = useMemo(
    () => scenes.find((scene) => scene.id === selectedId) ?? scenes[0],
    [scenes, selectedId],
  );
  const totalSeconds = scenes.reduce((total, scene) => total + scene.duration, 0);
  const dimensions = ASPECT_DIMENSIONS[aspect];
  const playerStyle = {
    width: aspect === '16:9' ? '100%' : 'auto',
    height: aspect === '16:9' ? 'auto' : '100%',
    maxWidth: '100%',
    maxHeight: '100%',
    aspectRatio: ASPECT_CSS[aspect],
  };

  useEffect(() => {
    if (!selectedScene && scenes[0]) {
      setSelectedId(scenes[0].id);
    }
  }, [scenes, selectedScene]);

  if (!selectedScene) {
    return (
      <section className="page">
        <div className="empty-state">No scenes yet.</div>
      </section>
    );
  }

  const selectedIndex = Math.max(
    0,
    scenes.findIndex((scene) => scene.id === selectedScene.id),
  );
  const selectedDuration = Math.max(1, selectedScene.duration * 30);

  useEffect(() => {
    setCurrentFrame(0);
    setIsScenePlaying(false);
  }, [selectedScene.id]);

  useEffect(() => {
    const player = playerRef.current;
    if (!player) {
      return undefined;
    }
    const onPlay = () => setIsScenePlaying(true);
    const onPause = () => setIsScenePlaying(false);
    const onEnded = () => setIsScenePlaying(false);
    const onFrameUpdate = ({ detail }: { detail: { frame: number } }) => setCurrentFrame(detail.frame);

    player.addEventListener('play', onPlay);
    player.addEventListener('pause', onPause);
    player.addEventListener('ended', onEnded);
    player.addEventListener('frameupdate', onFrameUpdate);

    return () => {
      player.removeEventListener('play', onPlay);
      player.removeEventListener('pause', onPause);
      player.removeEventListener('ended', onEnded);
      player.removeEventListener('frameupdate', onFrameUpdate);
    };
  }, [selectedScene.id]);

  const addScene = () => {
    const next = {
      id: crypto.randomUUID(),
      title: tr("新场景"),
      text: '',
      narration: '',
      template: 'TitleSlide' as SceneTemplate,
      duration: 5,
      props: { kicker: 'WEBCLAW', title: tr("新场景"), subtitle: tr("从这里开始编辑"), bgColor: '#0f172a' },
    };
    setScenes([...scenes, next]);
    setSelectedId(next.id);
  };

  const duplicateScene = () => {
    const copy = {
      ...selectedScene,
      id: crypto.randomUUID(),
      title: `${selectedScene.title}${tr(" 副本")}`,
      props: { ...selectedScene.props },
      audio: undefined,
    };
    const nextScenes = [...scenes];
    nextScenes.splice(selectedIndex + 1, 0, copy);
    setScenes(nextScenes);
    setSelectedId(copy.id);
  };

  const deleteScene = () => {
    if (scenes.length <= 1) {
      return;
    }
    const nextScenes = scenes.filter((scene) => scene.id !== selectedScene.id);
    setScenes(nextScenes);
    setSelectedId(nextScenes[Math.max(0, selectedIndex - 1)].id);
  };

  const updateProps = (raw: string) => {
    try {
      updateScene(selectedScene.id, { props: JSON.parse(raw) as Record<string, unknown> });
    } catch {
      // Keep the last valid props while the user is typing invalid JSON.
    }
  };

  const updateProp = (key: string, value: unknown) => {
    updateScene(selectedScene.id, { props: { ...selectedScene.props, [key]: value } });
  };

  const toggleScenePlayback = (event: SyntheticEvent) => {
    const player = playerRef.current;
    if (!player) {
      return;
    }
    if (player.isPlaying()) {
      player.pause();
      setIsScenePlaying(false);
      return;
    }
    if (player.getCurrentFrame() >= selectedDuration - 1) {
      player.seekTo(0);
      setCurrentFrame(0);
    }
    player.play(event);
    setIsScenePlaying(true);
  };

  const seekScene = (frame: number) => {
    playerRef.current?.seekTo(frame);
    setCurrentFrame(frame);
  };

  const changeTemplate = (template: SceneTemplate) => {
    const existingBg = selectedScene.props.bgColor;
    const defaults =
      template === 'BulletPoints'
        ? { title: selectedScene.title, bullets: [tr("第一点"), tr("第二点"), tr("第三点")], bgColor: existingBg ?? '#0b1220' }
        : template === 'BigStat'
          ? { stat: '5×', label: selectedScene.title, bgColor: existingBg ?? '#134e4a' }
          : template === 'Quote'
            ? { quote: selectedScene.narration || selectedScene.title, author: 'WebClaw', bgColor: existingBg ?? '#0a0f1c' }
            : template === 'CodeExplainer'
              ? { caption: selectedScene.title, code: selectedScene.text || 'render(scenes)', bgColor: existingBg ?? '#0c1322' }
              : template === 'ImageFrame'
                ? { caption: selectedScene.title, subtitle: selectedScene.text || tr("产品截图 / B-roll"), bgColor: existingBg ?? '#0b1220' }
                : { kicker: 'WEBCLAW', title: selectedScene.title, subtitle: selectedScene.text, bgColor: existingBg ?? '#0f172a' };
    updateScene(selectedScene.id, { template, props: defaults });
  };

  return (
    <section className="storyboard-layout">
      <aside className="scene-strip">
        <div className="strip-head">
          <div>
            <strong>{tr("分镜")}</strong>
            <span className="tag-dim">
              {scenes.length}{tr(" 场景 · ")}{totalSeconds}s
            </span>
          </div>
          <button className="btn btn-soft btn-icon" onClick={addScene} title={tr("添加场景")}>
            <ListPlus size={16} />
          </button>
        </div>
        <div className="strip-list">
          {scenes.map((scene, index) => {
            const active = scene.id === selectedScene.id;
            return (
              <button
                key={scene.id}
                className={active ? 'scene-thumb active' : 'scene-thumb'}
                onClick={() => setSelectedId(scene.id)}
              >
                <div className="thumb-stage" style={{ aspectRatio: ASPECT_CSS[aspect] }}>
                  <span>{String(index + 1).padStart(2, '0')}</span>
                  <SceneVisual scene={scene} compact />
                  <em>{scene.duration}s</em>
                </div>
                <div className="thumb-meta">
                  <span>{scene.title}</span>
                  <small>{tr(templateLabels[scene.template])}</small>
                </div>
              </button>
            );
          })}
        </div>
      </aside>

      <div className="storyboard-center">
        <div className="canvas-toolbar">
          <span className="pill pill-accent">
            <Sparkles size={13} />
            {tr(templateLabels[selectedScene.template])}
          </span>
          <strong>{selectedScene.title}</strong>
          <div className="toolbar-actions">
            <button className="btn btn-icon btn-ghost" onClick={() => moveScene(selectedScene.id, -1)} title={t.sceneCard.moveUp}>
              <ArrowUp size={15} />
            </button>
            <button className="btn btn-icon btn-ghost" onClick={() => moveScene(selectedScene.id, 1)} title={t.sceneCard.moveDown}>
              <ArrowDown size={15} />
            </button>
            <button className="btn btn-icon btn-ghost" onClick={duplicateScene} title={tr("复制")}>
              <Copy size={15} />
            </button>
            <button className="btn btn-icon btn-ghost" onClick={deleteScene} disabled={scenes.length <= 1} title={tr("删除")}>
              <Trash2 size={15} />
            </button>
          </div>
        </div>
        <div className="canvas-area">
          <div className="scene-player-frame">
            <Player
              ref={playerRef}
              key={selectedScene.id}
              component={VideoComposition}
              inputProps={{ scenes: [selectedScene], aspect, captions }}
              durationInFrames={selectedDuration}
              compositionWidth={dimensions.width}
              compositionHeight={dimensions.height}
              fps={30}
              controls={false}
              moveToBeginningWhenEnded
              style={playerStyle}
            />
          </div>
          <div className="scene-scrubber">
            <button className="btn btn-primary btn-icon" onClick={toggleScenePlayback} title={isScenePlaying ? tr("暂停") : tr("播放")}>
              {isScenePlaying ? <Pause size={16} /> : <Play size={16} />}
            </button>
            <input
              className="scene-range"
              type="range"
              min={0}
              max={Math.max(0, selectedDuration - 1)}
              value={Math.min(currentFrame, selectedDuration - 1)}
              onChange={(event) => seekScene(Number(event.target.value))}
            />
            <small>
              {(Math.min(currentFrame, selectedDuration - 1) / 30).toFixed(1)}s / {selectedScene.duration}s
            </small>
          </div>
        </div>
      </div>

      <aside className="properties-panel">
        <div className="properties-head">{t.sceneManager.title}</div>
        <div className="properties-scroll">
          <label>
            <span className="field-label">{tr("场景名称")}</span>
            <input
              className="input"
              value={selectedScene.title}
              onChange={(event) => updateScene(selectedScene.id, { title: event.target.value })}
            />
          </label>
          <label>
            <span className="field-label">
              <Layers3 size={13} />
              {t.sceneCard.template}
            </span>
            <div className="template-grid">
              {templates.map((template) => {
                const Icon = TEMPLATE_ICONS[template];
                return (
                  <button
                    className={selectedScene.template === template ? 'active' : ''}
                    key={template}
                    onClick={() => changeTemplate(template)}
                  >
                    <Icon size={17} />
                    <span>{tr(templateLabels[template])}</span>
                  </button>
                );
              })}
            </div>
          </label>
          <label>
            <span className="field-label">
              <Clock3 size={13} />
              {t.sceneCard.duration} · {selectedScene.duration}s
            </span>
            <input
              type="range"
              min={2}
              max={20}
              value={selectedScene.duration}
              onChange={(event) => updateScene(selectedScene.id, { duration: Number(event.target.value) })}
            />
          </label>
          <div className="template-fields">
            {selectedScene.template === 'TitleSlide' && (
              <>
                <label>
                  <span className="field-label">{tr("标签")}</span>
                  <input className="input" value={String(selectedScene.props.kicker ?? '')} onChange={(event) => updateProp('kicker', event.target.value)} />
                </label>
                <label>
                  <span className="field-label">{tr("主标题")}</span>
                  <input className="input" value={String(selectedScene.props.title ?? '')} onChange={(event) => updateProp('title', event.target.value)} />
                </label>
                <label>
                  <span className="field-label">{tr("副标题")}</span>
                  <input className="input" value={String(selectedScene.props.subtitle ?? '')} onChange={(event) => updateProp('subtitle', event.target.value)} />
                </label>
              </>
            )}
            {selectedScene.template === 'BulletPoints' && (
              <>
                <label>
                  <span className="field-label">{tr("标题")}</span>
                  <input className="input" value={String(selectedScene.props.title ?? '')} onChange={(event) => updateProp('title', event.target.value)} />
                </label>
                <label>
                  <span className="field-label">{tr("要点")}</span>
                  <textarea
                    className="textarea"
                    value={(Array.isArray(selectedScene.props.bullets) ? selectedScene.props.bullets : []).map(String).join('\n')}
                    onChange={(event) => updateProp('bullets', event.target.value.split('\n').filter(Boolean))}
                  />
                </label>
              </>
            )}
            {selectedScene.template === 'BigStat' && (
              <>
                <label>
                  <span className="field-label">{tr("数字")}</span>
                  <input className="input" value={String(selectedScene.props.stat ?? '')} onChange={(event) => updateProp('stat', event.target.value)} />
                </label>
                <label>
                  <span className="field-label">{tr("说明")}</span>
                  <input className="input" value={String(selectedScene.props.label ?? '')} onChange={(event) => updateProp('label', event.target.value)} />
                </label>
              </>
            )}
            {selectedScene.template === 'Quote' && (
              <>
                <label>
                  <span className="field-label">{tr("引文")}</span>
                  <textarea className="textarea" value={String(selectedScene.props.quote ?? '')} onChange={(event) => updateProp('quote', event.target.value)} />
                </label>
                <label>
                  <span className="field-label">{tr("署名")}</span>
                  <input className="input" value={String(selectedScene.props.author ?? '')} onChange={(event) => updateProp('author', event.target.value)} />
                </label>
              </>
            )}
            {selectedScene.template === 'CodeExplainer' && (
              <>
                <label>
                  <span className="field-label">{tr("标题")}</span>
                  <input className="input" value={String(selectedScene.props.caption ?? '')} onChange={(event) => updateProp('caption', event.target.value)} />
                </label>
                <label>
                  <span className="field-label">{tr("代码")}</span>
                  <textarea className="textarea mono small-mono" value={String(selectedScene.props.code ?? '')} onChange={(event) => updateProp('code', event.target.value)} />
                </label>
              </>
            )}
            {selectedScene.template === 'ImageFrame' && (
              <>
                <label>
                  <span className="field-label">{tr("字幕")}</span>
                  <input className="input" value={String(selectedScene.props.caption ?? '')} onChange={(event) => updateProp('caption', event.target.value)} />
                </label>
                <label>
                  <span className="field-label">{tr("说明")}</span>
                  <input className="input" value={String(selectedScene.props.subtitle ?? '')} onChange={(event) => updateProp('subtitle', event.target.value)} />
                </label>
              </>
            )}
            {selectedScene.template === 'CTA' && (
              <>
                <label>
                  <span className="field-label">{tr("标签")}</span>
                  <input className="input" value={String(selectedScene.props.kicker ?? '')} onChange={(event) => updateProp('kicker', event.target.value)} />
                </label>
                <label>
                  <span className="field-label">{tr("主标题")}</span>
                  <input className="input" value={String(selectedScene.props.title ?? '')} onChange={(event) => updateProp('title', event.target.value)} />
                </label>
                <label>
                  <span className="field-label">{tr("副标题")}</span>
                  <input className="input" value={String(selectedScene.props.subtitle ?? '')} onChange={(event) => updateProp('subtitle', event.target.value)} />
                </label>
                <label>
                  <span className="field-label">{tr("行动按钮")}</span>
                  <input className="input" value={String(selectedScene.props.actionText ?? '')} onChange={(event) => updateProp('actionText', event.target.value)} />
                </label>
              </>
            )}
            <label>
              <span className="field-label">{tr("背景色")}</span>
              <input className="input color-input" type="color" value={String(selectedScene.props.bgColor ?? '#0f172a')} onChange={(event) => updateProp('bgColor', event.target.value)} />
            </label>
          </div>
          <label>
            <span className="field-label">{t.sceneCard.narration}</span>
            <textarea
              className="textarea"
              value={selectedScene.narration}
              onChange={(event) => updateScene(selectedScene.id, { narration: event.target.value })}
            />
          </label>
          <button className="btn btn-ghost btn-sm advanced-toggle" onClick={() => setAdvanced(!advanced)}>
            <Code2 size={13} />
            {advanced ? tr("返回可视化编辑") : tr("高级 JSON 编辑")}
          </button>
          {advanced && (
            <label>
              <span className="field-label">{t.sceneCard.propsJson}</span>
              <textarea
                className="textarea mono"
                value={JSON.stringify(selectedScene.props, null, 2)}
                onChange={(event) => updateProps(event.target.value)}
                spellCheck={false}
              />
            </label>
          )}
          <div className="asset-section">
            <span className="field-label">
              <Image size={13} />{tr("素材背景")}</span>
            <div className="path-row">
              <input
                className="input"
                value={assetQuery || selectedScene.background?.query || ''}
                onChange={(event) => setAssetQuery(event.target.value)}
                placeholder={tr("Pexels 关键词")}
              />
              <button
                className="btn btn-ghost btn-icon"
                title={tr("搜索素材")}
                onClick={async () => {
                  const query = (assetQuery || selectedScene.background?.query || selectedScene.title).trim();
                  setAssetStatus(tr("搜索中..."));
                  try {
                    const orientation = aspect === '9:16' ? 'portrait' : aspect === '1:1' ? 'square' : 'landscape';
                    const result = await fetchAssets({
                      query,
                      count: 6,
                      orientation,
                      apiKey: settings.pexelsApiKey,
                    });
                    setAssetQuery(result.query);
                    setAssetCandidates(result.candidates);
                    setAssetStatus(result.candidates.length ? `${result.candidates.length}${tr(" 个候选")}` : tr("没有找到候选素材"));
                  } catch (error) {
                    setAssetStatus(String(error));
                  }
                }}
              >
                <Search size={15} />
              </button>
            </div>
            <div className="asset-actions">
              <button
                className="btn btn-soft btn-sm"
                onClick={() => updateScene(selectedScene.id, { background: { kind: 'none' } })}
              >{tr("清除背景")}</button>
              <span className="tag-dim">{assetStatus}</span>
            </div>
            {assetCandidates.length > 0 && (
              <div className="asset-grid">
                {assetCandidates.map((asset) => {
                  const active = selectedScene.background?.assetPath === asset.localPath;
                  return (
                    <button
                      key={asset.localPath}
                      className={active ? 'asset-tile active' : 'asset-tile'}
                      onClick={() =>
                        updateScene(selectedScene.id, {
                          background: {
                            kind: asset.type,
                            assetPath: asset.localPath,
                            query: assetQuery,
                            fit: 'cover',
                            kenBurns: asset.type === 'image',
                          },
                        })
                      }
                    >
                      {asset.thumb ? <img src={asset.thumb} alt="" /> : <span>{asset.type}</span>}
                      <em>{asset.type === 'video' ? tr("视频") : tr("图片")}</em>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <div className="voice-state">
            {selectedScene.audio ? (
              <span className="pill pill-accent">{selectedScene.audio.duration.toFixed(1)}s</span>
            ) : (
              <span className="pill pill-muted">{tr("未生成配音")}</span>
            )}
            <button
              className="btn btn-soft btn-sm"
              onClick={async () => {
                const output = `${selectedScene.id}.mp3`;
                const result = await generateTts({ text: selectedScene.narration, voice, output, engine, project: currentProjectId ?? undefined });
                updateScene(selectedScene.id, {
                  duration: Math.max(2, Math.ceil(result.duration)),
                  audio: { path: result.output, duration: result.duration, wordsPath: result.wordsPath },
                  captions: result.words ?? [],
                });
              }}
            >
              <Volume2 size={14} />
              {t.sceneCard.generateTts}
            </button>
          </div>
        </div>
      </aside>
    </section>
  );
}
