import { t } from '../i18n/index.js';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useMediaStatus } from '../SystemStatusContext';
import Button from './Button';
import mediaPrevIcon from '../assets/media_prev.png';
import mediaNextIcon from '../assets/media_next.png';
import { ExpandedSlider, useSliderExpansion } from './ExpandedSlider';
import { MediaArtwork, MediaProgress } from './MediaVisuals';
import './MediaControl.css';

const LONG_PRESS_DURATION = 220;

const formatTime = (seconds) => {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--';
  const rounded = Math.floor(seconds);
  return `${Math.floor(rounded / 60)}:${String(rounded % 60).padStart(2, '0')}`;
};

const MediaControl = ({
  gridColumn = 'span 5',
  className = '',
  settings,
  visible = true,
  onSeekPhaseChange,
  onExpandDirectionChange,
}) => {
  const { metadata, artwork: currentArtwork, unavailable } = useMediaStatus();
  const [titleAnimationStyle, setTitleAnimationStyle] = useState({});
  const [isPressing, setIsPressing] = useState(false);
  const [timeline, setTimeline] = useState(null);
  const [seekPosition, setSeekPosition] = useState(0);
  const [timelineError, setTimelineError] = useState('');

  const titleContainerRef = useRef(null);
  const { phase: seekPhase, geometry, open, close: closeSeekPanel } = useSliderExpansion(titleContainerRef, 0.62);
  const titleRef = useRef(null);
  const sliderRef = useRef(null);
  const longPressTimerRef = useRef(null);
  const seekPreviewTimerRef = useRef(null);
  const gestureRef = useRef(null);
  const draggingRef = useRef(false);
  const seekPositionRef = useRef(0);
  const timelineRef = useRef(null);
  const timelineBaseRef = useRef(null);
  const pendingSeekRef = useRef(null);
  const seekProtectionRef = useRef(null);

  const hasMedia = metadata !== null;
  const displayTitle = metadata?.title ?? (unavailable ? t("Media info unavailable") : t("Nothing playing"));
  const { spinningArtwork, showProgress } = settings ?? {};
  const seekActive = seekPhase === 'opening' || seekPhase === 'open';
  const showTimeline = visible && hasMedia && (spinningArtwork || showProgress);
  const trackTimeline = visible && (seekActive || showTimeline);
  const animatePosition = visible && (seekActive || (hasMedia && showProgress)) && timeline?.playing;

  useEffect(() => {
    onSeekPhaseChange?.(seekPhase);
    if (seekPhase === 'closed') setTimelineError('');
  }, [onSeekPhaseChange, seekPhase]);

  useEffect(() => {
    if (geometry) onExpandDirectionChange?.(geometry.direction);
  }, [geometry, onExpandDirectionChange]);

  useEffect(() => () => {
    window.clearTimeout(longPressTimerRef.current);
    window.clearTimeout(seekPreviewTimerRef.current);
  }, []);

  const refreshTimeline = useCallback(async () => {
    try {
      const receivedTimeline = await invoke('get_media_timeline');
      let nextTimeline = receivedTimeline;
      const protection = seekProtectionRef.current;
      if (protection && performance.now() < protection.until) {
        const expectedPosition = Math.min(
          receivedTimeline.maximum,
          protection.position
            + ((performance.now() - protection.startedAt) / 1000)
              * (receivedTimeline.playing ? receivedTimeline.playbackRate : 0),
        );
        if (Math.abs(receivedTimeline.position - expectedPosition) > 2) {
          nextTimeline = { ...receivedTimeline, position: expectedPosition };
        } else {
          seekProtectionRef.current = null;
        }
      } else if (protection) {
        seekProtectionRef.current = null;
      }
      timelineRef.current = nextTimeline;
      timelineBaseRef.current = {
        position: nextTimeline.position,
        updatedAt: performance.now(),
        playbackRate: nextTimeline.playbackRate,
        maximum: nextTimeline.maximum,
      };
      setTimeline(nextTimeline);
      setTimelineError('');
      if (!draggingRef.current) {
        seekPositionRef.current = nextTimeline.position;
        setSeekPosition(nextTimeline.position);
      }
    } catch {
      timelineRef.current = null;
      timelineBaseRef.current = null;
      setTimeline(null);
      setTimelineError(t("Playback position is unavailable for this media"));
    }
  }, []);

  useEffect(() => {
    if (!trackTimeline) return undefined;

    let disposed = false;
    let timerId = null;
    const update = async () => {
      await refreshTimeline();
      if (!disposed) timerId = window.setTimeout(update, 1000);
    };
    update();

    return () => {
      disposed = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [refreshTimeline, trackTimeline]);

  useEffect(() => {
    if (!animatePosition) return undefined;

    const timerId = window.setInterval(() => {
      if (draggingRef.current || !timelineBaseRef.current) return;
      const base = timelineBaseRef.current;
      const elapsedSeconds = (performance.now() - base.updatedAt) / 1000;
      const nextPosition = Math.min(
        base.maximum,
        base.position + elapsedSeconds * base.playbackRate,
      );
      seekPositionRef.current = nextPosition;
      setSeekPosition(nextPosition);
    }, 100);

    return () => window.clearInterval(timerId);
  }, [animatePosition]);

  useLayoutEffect(() => {
    const container = titleContainerRef.current;
    const title = titleRef.current;
    if (!container || !title) return undefined;

    let animationFrameId = null;
    const updateTitleAnimation = () => {
      if (animationFrameId !== null) cancelAnimationFrame(animationFrameId);
      animationFrameId = requestAnimationFrame(() => {
        animationFrameId = null;
        const containerWidth = container.clientWidth;
        const textWidth = title.scrollWidth;

        if (!hasMedia || containerWidth <= 0 || textWidth <= containerWidth) {
          setTitleAnimationStyle({});
          return;
        }

        setTitleAnimationStyle({
          '--scroll-width': `${containerWidth - textWidth}px`,
          animation: `scroll-left ${Math.max(4, textWidth / 40)}s linear infinite`,
        });
      });
    };

    updateTitleAnimation();
    const resizeObserver = new ResizeObserver(updateTitleAnimation);
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
      if (animationFrameId !== null) cancelAnimationFrame(animationFrameId);
    };
  }, [displayTitle, hasMedia]);

  const openSeekPanel = () => {
    refreshTimeline();
    open();
  };

  const handleCenterPointerDown = (event) => {
    if (seekPhase !== 'closed') return;
    event.preventDefault();
    setIsPressing(true);
    refreshTimeline();
    event.currentTarget.setPointerCapture(event.pointerId);
    gestureRef.current = {
      pointerId: event.pointerId,
      lastX: event.clientX,
      longPress: false,
      dragStarted: false,
      adjustedPosition: false,
      longPressAnchorX: event.clientX,
    };
    longPressTimerRef.current = window.setTimeout(() => {
      if (!gestureRef.current) return;
      gestureRef.current.longPress = true;
      gestureRef.current.longPressAnchorX = gestureRef.current.lastX;
      setIsPressing(false);
      openSeekPanel();
    }, LONG_PRESS_DURATION);
  };

  const scheduleSeekPreview = (position) => {
    pendingSeekRef.current = position;
    if (seekPreviewTimerRef.current !== null) return;
    seekPreviewTimerRef.current = window.setTimeout(() => {
      seekPreviewTimerRef.current = null;
      seekProtectionRef.current = {
        position: pendingSeekRef.current,
        startedAt: performance.now(),
        until: performance.now() + 2000,
      };
      invoke('seek_media_position', { positionSeconds: pendingSeekRef.current }).catch(() => {});
    }, 120);
  };

  const updateLongPressDrag = (gesture, clientX) => {
    const currentTimeline = timelineRef.current;
    if (!currentTimeline?.canSeek) return;
    const duration = currentTimeline.maximum - currentTimeline.minimum;
    if (duration <= 0) return;

    if (!gesture.dragStarted) {
      const initialDistance = clientX - gesture.longPressAnchorX;
      if (Math.abs(initialDistance) < 8) return;
      gesture.dragStarted = true;
      gesture.dragOriginX = gesture.longPressAnchorX + Math.sign(initialDistance) * 8;
      gesture.dragOriginPosition = seekPositionRef.current;
    }

    const sliderWidth = sliderRef.current?.getBoundingClientRect().width || window.innerWidth * 0.65;
    const dragRange = Math.max(360, sliderWidth);
    const nextPosition = Math.min(
      currentTimeline.maximum,
      Math.max(
        currentTimeline.minimum,
        gesture.dragOriginPosition + ((clientX - gesture.dragOriginX) / dragRange) * duration,
      ),
    );
    gesture.adjustedPosition = true;
    draggingRef.current = true;
    seekPositionRef.current = nextPosition;
    setSeekPosition(nextPosition);
    scheduleSeekPreview(nextPosition);
  };

  const handleCenterPointerMove = (event) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    gesture.lastX = event.clientX;
    if (gesture.longPress) updateLongPressDrag(gesture, event.clientX);
  };

  const finishCenterGesture = (event, cancelled = false) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    window.clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = null;
    setIsPressing(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    gestureRef.current = null;

    if (gesture.longPress) {
      if (!cancelled && (gesture.dragStarted || Math.abs(event.clientX - gesture.longPressAnchorX) >= 8)) {
        updateLongPressDrag(gesture, event.clientX);
      }
      window.clearTimeout(seekPreviewTimerRef.current);
      seekPreviewTimerRef.current = null;
      if (gesture.adjustedPosition && timelineRef.current?.canSeek) {
        seekProtectionRef.current = {
          position: seekPositionRef.current,
          startedAt: performance.now(),
          until: performance.now() + 2000,
        };
        invoke('seek_media_position', { positionSeconds: seekPositionRef.current }).catch((error) => {
          setTimelineError(String(error));
        });
      }
      draggingRef.current = false;
      closeSeekPanel();
    } else if (!cancelled) {
      openSeekPanel();
    }
  };

  const handleSeekInput = (nextPosition) => {
    draggingRef.current = true;
    seekPositionRef.current = nextPosition;
    setSeekPosition(nextPosition);
  };

  const commitSeek = async () => {
    if (!draggingRef.current || !timeline?.canSeek) return;
    draggingRef.current = false;
    seekProtectionRef.current = {
      position: seekPositionRef.current,
      startedAt: performance.now(),
      until: performance.now() + 2000,
    };
    try {
      await invoke('seek_media_position', { positionSeconds: seekPositionRef.current });
      refreshTimeline();
    } catch (error) {
      setTimelineError(String(error));
    }
  };

  const minimum = timeline?.minimum ?? 0;
  const maximum = timeline?.maximum ?? 1;
  const canSeek = Boolean(timeline?.canSeek && maximum > minimum);
  const elapsed = Math.max(0, seekPosition - minimum);
  const duration = Math.max(0, maximum - minimum);
  const progress = hasMedia && timeline && duration > 0 ? Math.min(1, elapsed / duration) : 0;

  return (
    <>
      <div
        className={['media-control', className].filter(Boolean).join(' ')}
        style={{ gridColumn }}
      >
        <Button style={{ gridColumn: 'span 1', borderRadius: '8px 0 0 8px' }} onClick={() => invoke('press_media_previous')} icon={mediaPrevIcon} />

        <div className="media-info-center">
          <MediaArtwork artwork={currentArtwork} spinningArtwork={spinningArtwork}
            playing={hasMedia && timeline?.playing === true} alt={t('Artwork')}
            onClick={() => invoke('press_media_toggle')} />
          <div
            className={`media-text-info${isPressing ? ' is-pressing' : ''}`}
            ref={titleContainerRef}
            onPointerDown={handleCenterPointerDown}
            onPointerMove={handleCenterPointerMove}
            onPointerUp={finishCenterGesture}
            onPointerCancel={(event) => finishCenterGesture(event, true)}
          >
            <p className="media-title" style={titleAnimationStyle} ref={titleRef}>{displayTitle}</p>
            <p className="media-artist">{metadata?.artist || ''}</p>
          </div>
        </div>

        <Button style={{ gridColumn: 'span 1', borderRadius: '0 8px 8px 0' }} onClick={() => invoke('press_media_next')} icon={mediaNextIcon} />
        {showProgress && <MediaProgress fraction={progress} />}
      </div>

      <ExpandedSlider variant="media-seek" phase={seekPhase} geometry={geometry} sliderRef={sliderRef}
        min={minimum} max={maximum} step={0.1} value={seekPosition} disabled={!canSeek}
        label={t("Playback position")} onValueChange={handleSeekInput} onCommit={commitSeek}
        before={<span className="media-seek-time">{formatTime(elapsed)}</span>}
        after={<span className="media-seek-time">-{formatTime(Math.max(0, duration - elapsed))}</span>}
        message={!canSeek && <span className="media-seek-message">{timelineError || t("Seeking unavailable")}</span>}
        closeLabel={t("Close playback position")} closeHandlers={{ onClick: closeSeekPanel }} />
    </>
  );
};

export default MediaControl;
