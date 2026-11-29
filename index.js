import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import { io } from 'socket.io-client';
import { AuthModals } from './AuthModals';
import {
  ArrowLeft, ArrowRight, Bot, Brain, Check, CheckCircle2, Flame, House, UserRound,
  ChevronDown, ChevronRight, CircleHelp, Clock3, Copy, Crown, Download,
  Flag, Gem, Handshake, History, Lightbulb, Menu, MessageCircle, Minus, Moon, Plus, RotateCcw,
  Settings, Shield, ShieldCheck, Sparkles, Sun, Swords, Target, Trophy, Undo2, Users, Volume2, VolumeX, Wifi, X, Zap
} from 'lucide-react';
import { bestMove, stopEngine } from './stockfish.js';
import { boardThemes, dailyPuzzle } from './data.js';
import { getAiXpReward, getKingdomProgress, getPuzzleXpReward, getRatingDivision, RATING_DIVISIONS, DAILY_AI_XP_GAME_LIMIT } from '../shared/progression.js';

const API = (import.meta.env.VITE_MULTIPLAYER_URL || (import.meta.env.DEV ? 'http://localhost:3001' : '')).replace(/\/+$/, '');
const SESSION_KEY = 'chessknockz.session';
const DEFAULT_PROFILE = {
  name: 'Guest Player', rating: 800, wins: 0, losses: 0, draws: 0, gems: 250,
  practiceXp: 0, aiRewardDate: '', aiRewardGames: 0, streakRewardMilestones: 0,
  puzzlesSolved: 0, completedPuzzles: [], unlockedThemes: ['classic'], theme: 'classic',
  darkMode: true, sound: true, showMoveHints: true, streak: 0, lastActive: '', history: []
};
const TIME_CONTROLS = [
  { id: '1+0', label: 'Bullet', seconds: 60, increment: 0 },
  { id: '3+2', label: 'Blitz', seconds: 180, increment: 2 },
  { id: '5+0', label: 'Rapid', seconds: 300, increment: 0 },
  { id: '10+0', label: 'Rapid', seconds: 600, increment: 0 },
  { id: '15+10', label: 'Classical', seconds: 900, increment: 10 }
];

function readProfile() {
  try {
    const saved = JSON.parse(localStorage.getItem('chessknockz.profile') || 'null');
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return DEFAULT_PROFILE;
    const { completedLessons: _retiredLessons, ...savedProfile } = saved;
    return {
      ...DEFAULT_PROFILE, ...savedProfile,
      streakRewardMilestones: Number.isInteger(savedProfile.streakRewardMilestones)
        ? savedProfile.streakRewardMilestones : Math.floor(Math.max(0, Number(savedProfile.streak) || 0) / 7),
      completedPuzzles: Array.isArray(saved.completedPuzzles) ? saved.completedPuzzles : [],
      unlockedThemes: Array.isArray(saved.unlockedThemes) ? saved.unlockedThemes : ['classic'],
      history: Array.isArray(saved.history) ? saved.history : []
    };
  } catch { return DEFAULT_PROFILE; }
}

function readSession() {
  try {
    const value = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    return value && typeof value.deviceKey === 'string' ? value : null;
  } catch { return null; }
}
function createDeviceKey() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(24);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('') || `${Date.now()}-${Math.random()}-${Math.random()}`;
}

function playChessSound(enabled, kind = 'move') {
  if (!enabled || typeof window === 'undefined') return;
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) return;
  try {
    const context = new AudioContextClass();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const settings = {
      move: { frequency: 420, duration: 0.065, wave: 'sine' },
      capture: { frequency: 255, duration: 0.11, wave: 'triangle' },
      check: { frequency: 690, duration: 0.14, wave: 'sine' },
      result: { frequency: 530, duration: 0.22, wave: 'triangle' }
    }[kind] || { frequency: 420, duration: 0.065, wave: 'sine' };
    oscillator.type = settings.wave;
    oscillator.frequency.setValueAtTime(settings.frequency, context.currentTime);
    if (kind === 'capture') oscillator.frequency.exponentialRampToValueAtTime(165, context.currentTime + settings.duration);
    gain.gain.setValueAtTime(0.0001, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.12, context.currentTime + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + settings.duration);
    oscillator.connect(gain); gain.connect(context.destination);
    oscillator.start(); oscillator.stop(context.currentTime + settings.duration + 0.01);
    oscillator.onended = () => context.close().catch(() => {});
  } catch { /* Audio is an optional enhancement; game actions must continue silently. */ }
}

function formatClock(seconds) {
  const safe = Math.max(0, Number(seconds) || 0);
  const m = Math.floor(safe / 60), s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
function formatDate(value) {
  try { return new Date(value).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }); }
  catch { return '—'; }
}
function statusText(game) {
  if (game.isCheckmate()) return 'Checkmate';
  if (game.isStalemate()) return 'Stalemate';
  if (game.isThreefoldRepetition()) return 'Threefold repetition';
  if (game.isInsufficientMaterial()) return 'Insufficient material';
  if (game.isDraw()) return 'Draw';
  if (game.isCheck()) return `${game.turn() === 'w' ? 'White' : 'Black'} is in check`;
  return `${game.turn() === 'w' ? 'White' : 'Black'} to move`;
}
function createRecordedGame({ white = 'Player', black = 'Arena Engine', timeControl = '5+0' } = {}) {
  const game = new Chess();
  const now = new Date();
  const date = `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, '0')}.${String(now.getDate()).padStart(2, '0')}`;
  game.header('Event', 'Chess Knockz — Duel Arena');
  game.header('Site', 'Chess Knockz');
  game.header('Date', date);
  game.header('Round', '1');
  game.header('White', white);
  game.header('Black', black);
  game.header('TimeControl', timeControl);
  game.header('Result', '*');
  return game;
}

function moveGroups(game) {
  const moves = game.history();
  const rows = [];
  for (let i = 0; i < moves.length; i += 2) rows.push({ number: i / 2 + 1, white: moves[i], black: moves[i + 1] || '…' });
  return rows;
}

function App() {
  const [profile, setProfile] = useState(readProfile);
  const [sessionReady, setSessionReady] = useState(false);
  const [sessionStatus, setSessionStatus] = useState('connecting');
  const [multiplayerError, setMultiplayerError] = useState('');
  const [serverPlayer, setServerPlayer] = useState(null);
  const [serverMatches, setServerMatches] = useState([]);
  const [serverLeaderboard, setServerLeaderboard] = useState([]);
  const [arenaStats, setArenaStats] = useState({ onlinePlayers: 0, queuedPlayers: 0, activeGames: 0 });
  const [page, setPage] = useState('home');
  const [splash, setSplash] = useState(true);
  const [splashTip, setSplashTip] = useState(0);
  const [matchmaking, setMatchmaking] = useState(false);
  const [toast, setToast] = useState('');
  const [mobileMenu, setMobileMenu] = useState(false);
  const [game, setGame] = useState(() => createRecordedGame());
  const [gameMode, setGameMode] = useState('ai');
  const [skill, setSkill] = useState(8);
  const [timeControl, setTimeControl] = useState('5+0');
  const [clocks, setClocks] = useState({ white: 300, black: 300 });
  const [clockStarted, setClockStarted] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [engineStatus, setEngineStatus] = useState('Ready');
  const [engineError, setEngineError] = useState('');
  const [selected, setSelected] = useState(null);
  const [pendingPromotion, setPendingPromotion] = useState(null);
  const [orientation, setOrientation] = useState('white');
  const [winner, setWinner] = useState('');
  const [gameMessage, setGameMessage] = useState('');
  const [onlineConnected, setOnlineConnected] = useState(false);
  const [roomCode, setRoomCode] = useState('');
  const [roomInput, setRoomInput] = useState('');
  const [opponentName, setOpponentName] = useState('Waiting for player');
  const [onlineMatchType, setOnlineMatchType] = useState('private');
  const [chat, setChat] = useState([]);
  const [chatText, setChatText] = useState('');
  const [myColor, setMyColor] = useState('w');
  const [puzzleBank, setPuzzleBank] = useState([]);
  const [puzzleLoadError, setPuzzleLoadError] = useState('');
  const [puzzleIndex, setPuzzleIndex] = useState(0);
  const [puzzleGame, setPuzzleGame] = useState(() => new Chess(dailyPuzzle.fen));
  const [puzzleSelected, setPuzzleSelected] = useState(null);
  const [puzzleFeedback, setPuzzleFeedback] = useState('');
  const [puzzleSolved, setPuzzleSolved] = useState(false);
  const [puzzleSolutionIndex, setPuzzleSolutionIndex] = useState(1);
  const [puzzleFilter, setPuzzleFilter] = useState('All');
  const [puzzleTheme, setPuzzleTheme] = useState('All');
  const [puzzleHintLevel, setPuzzleHintLevel] = useState(0);
  const [puzzleAttempts, setPuzzleAttempts] = useState(0);
  const [profileName, setProfileName] = useState(profile.name);
  const [gameHistoryExpanded, setGameHistoryExpanded] = useState(false);
  const [accountMode, setAccountMode] = useState(() => readSession()?.accountType === 'email' ? 'email' : 'guest');
  const [authModalStep, setAuthModalStep] = useState(null);
  const openOnline = () => {
    if (accountMode !== 'email') setAuthModalStep('required');
    else navigateTo('online');
  };
  const socketRef = useRef(null);
  const sessionRef = useRef(readSession());
  const sessionPromiseRef = useRef(null);
  const gameRef = useRef(game);
  const completedGameRef = useRef('');
  const toastRef = useRef(null);
  const activeGameRef = useRef(false);
  const engineRunRef = useRef(0);
  const recordFinishedGameRef = useRef(null);
  const myColorRef = useRef('w');
  const activeClockSideRef = useRef('white');
  const clockLastTickRef = useRef(Date.now());
  const clockRemainderMsRef = useRef(0);

  useEffect(() => {
    let alive = true;
    fetch('/puzzles/puzzle-bank.json').then(response => { if (!response.ok) throw new Error('Puzzle bank is not installed yet.'); return response.json(); })
      .then(payload => { if (!alive) return; const rows = Array.isArray(payload.puzzles) ? payload.puzzles : []; setPuzzleBank(rows); if (rows[0]) { try { setPuzzleGame(new Chess(rows[0].fen)); setPuzzleIndex(0); setPuzzleSolutionIndex(0); setPuzzleFeedback('Find the best move.'); } catch { setPuzzleLoadError('The first puzzle could not be loaded.'); } } if (rows.length < 2000) setPuzzleLoadError(`Puzzle bank contains ${rows.length.toLocaleString()} puzzles; 2,000 are required.`); })
      .catch(() => { if (alive) setPuzzleLoadError('The 2,000-puzzle library has not been generated. Run the puzzle-bank build script in the project folder.'); });
    return () => { alive = false; };
  }, []);
  const clockExpiredRef = useRef(false);

  function switchActiveClockSide(side) {
    activeClockSideRef.current = side;
    clockLastTickRef.current = Date.now();
    clockRemainderMsRef.current = 0;
  }

  useEffect(() => { gameRef.current = game; }, [game]);
  useEffect(() => { try { localStorage.setItem('chessknockz.profile', JSON.stringify(profile)); } catch { /* Storage may be unavailable or full; gameplay remains local for this session. */ } }, [profile]);
  useEffect(() => { setProfileName(profile.name || 'Guest Player'); }, [profile.name]);
  useEffect(() => {
    const localDateKey = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    const today = localDateKey(new Date());
    if (profile.lastActive !== today) {
      const yesterday = localDateKey(new Date(Date.now() - 86400000));
      const continuedStreak = profile.lastActive === yesterday;
      const nextStreak = continuedStreak ? (profile.streak || 0) + 1 : 1;
      const claimedMilestones = continuedStreak ? (Number(profile.streakRewardMilestones) || 0) : 0;
      const earnedMilestones = Math.floor(nextStreak / 7);
      const streakXp = Math.max(0, earnedMilestones - claimedMilestones) * 50;
      updateProfile({
        lastActive: today,
        streak: nextStreak,
        streakRewardMilestones: Math.max(claimedMilestones, earnedMilestones),
        practiceXp: (Number(profile.practiceXp) || 0) + streakXp
      });
    }
  }, []);
  useEffect(() => {
    const tipTimer = setInterval(() => setSplashTip(value => (value + 1) % 4), 1250);
    const timer = setTimeout(() => setSplash(false), 4600);
    return () => { clearInterval(tipTimer); clearTimeout(timer); };
  }, []);
  useEffect(() => () => { stopEngine(); if (socketRef.current) socketRef.current.disconnect(); if (toastRef.current) clearTimeout(toastRef.current); }, []);
  useEffect(() => { ensurePlayerSession().catch(() => {}); }, []);
  useEffect(() => {
    if (!API) return undefined;
    let cancelled = false;
    const loadPublicArenaData = () => {
      Promise.all([
        fetch(`${API}/api/stats`).then(res => res.ok ? res.json() : null),
        fetch(`${API}/api/leaderboard`).then(res => res.ok ? res.json() : null)
      ]).then(([statsData, lbData]) => {
        if (cancelled) return;
        if (statsData && typeof statsData.onlinePlayers === 'number') {
          setArenaStats({
            onlinePlayers: statsData.onlinePlayers,
            queuedPlayers: statsData.queuedPlayers || 0,
            activeGames: statsData.activeGames || 0
          });
        }
        if (Array.isArray(lbData?.players)) setServerLeaderboard(lbData.players);
      }).catch(() => {});
    };
    loadPublicArenaData();
    const interval = setInterval(loadPublicArenaData, 20_000);
    return () => { cancelled = true; clearInterval(interval); };
  }, [page, serverPlayer?.games]);
  useEffect(() => {
    if (!['online', 'friend'].includes(page)) return;
    if (sessionReady) getSocket();
    else ensurePlayerSession().then(() => getSocket()).catch(() => {});
  }, [page, sessionReady]);
  useEffect(() => {
    if (!sessionReady || !sessionRef.current?.token) return;
    const headers = { Authorization: `Bearer ${sessionRef.current.token}` };
    let cancelled = false;
    Promise.all([
      fetch(`${API}/api/matches?limit=20`, { headers }).then(response => response.ok ? response.json() : Promise.reject(new Error('Match history unavailable'))),
      fetch(`${API}/api/leaderboard`).then(response => response.ok ? response.json() : Promise.reject(new Error('Leaderboard unavailable')))
    ]).then(([matchData, rankingData]) => {
      if (cancelled) return;
      setServerMatches(Array.isArray(matchData.matches) ? matchData.matches : []);
      setServerLeaderboard(Array.isArray(rankingData.players) ? rankingData.players : []);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [sessionReady, serverPlayer?.games]);

  useEffect(() => {
    if (!sessionReady || !sessionRef.current?.token || !profile.name || serverPlayer?.name === profile.name) return;
    let cancelled = false;
    fetch(`${API}/api/me`, { headers: { Authorization: `Bearer ${sessionRef.current.token}` } })
      .then(response => response.ok ? response.json() : Promise.reject(new Error('Session lookup failed')))
      .then(data => {
        if (cancelled || data.player?.name === profile.name) return null;
        return fetch(`${API}/api/me`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionRef.current.token}` }, body: JSON.stringify({ name: profile.name }) });
      })
      .then(response => response?.ok ? response.json() : null)
      .then(data => { if (!cancelled && data?.player) setServerPlayer(data.player); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [profile.name, sessionReady]);

  const notify = useCallback((message) => {
    setToast(message);
    if (toastRef.current) clearTimeout(toastRef.current);
    toastRef.current = setTimeout(() => setToast(''), 2700);
  }, []);

  async function ensurePlayerSession() {
    if (!API) {
      const error = new Error('Multiplayer server URL is not configured. Set VITE_MULTIPLAYER_URL to your public HTTPS server address and rebuild the app.');
      setSessionStatus('offline'); setMultiplayerError(error.message); throw error;
    }
    if (sessionPromiseRef.current) return sessionPromiseRef.current;
    const promise = (async () => {
      const prior = sessionRef.current || {};
      const deviceKey = prior.deviceKey || createDeviceKey();
      setSessionStatus('connecting');
      if (prior.accountType === 'email' && prior.token) {
        const existing = await fetch(`${API}/api/me`, { headers: { Authorization: `Bearer ${prior.token}` } });
        if (existing.ok) { const data = await existing.json(); setServerPlayer(data.player); setSessionReady(true); setSessionStatus('ready'); setAccountMode('email'); return prior; }
        localStorage.removeItem(SESSION_KEY); sessionRef.current = null;
      }
      const response = await fetch(`${API}/api/session/guest`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceKey, name: profile.name || 'Guest Player' })
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.error || `Multiplayer service returned ${response.status}`);
      }
      const data = await response.json();
      const session = { deviceKey, playerId: data.player.id, token: data.token, accountType: 'guest' };
      localStorage.setItem(SESSION_KEY, JSON.stringify(session));
      sessionRef.current = session;
      setServerPlayer(data.player);
      setSessionReady(true);
      setSessionStatus('ready');
      return session;
    })();
    sessionPromiseRef.current = promise;
    try { return await promise; }
    catch (error) { setSessionStatus('offline'); throw error; }
    finally { sessionPromiseRef.current = null; }
  }

  const acceptAccountSession = useCallback((data) => {
    const prior = sessionRef.current || {};
    const session = { ...prior, playerId: data.player.id, token: data.token, accountType: 'email' };
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    sessionRef.current = session; setServerPlayer(data.player); setSessionReady(true); setSessionStatus('ready'); setAccountMode('email');
    setProfile(previous => ({ ...previous, name: data.player.name || previous.name }));
  }, []);
  const logoutAccount = useCallback(async () => {
    try { if (sessionRef.current?.token) await fetch(`${API}/api/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${sessionRef.current.token}` } }); } catch {}
    localStorage.removeItem(SESSION_KEY); sessionRef.current = null; sessionPromiseRef.current = null;
    setSessionReady(false); setServerPlayer(null); setAccountMode('guest');
    try { await ensurePlayerSession(); } catch {}
  }, []);

  const activeTime = TIME_CONTROLS.find(item => item.id === timeControl) || TIME_CONTROLS[2];
  const currentStatus = statusText(game);
  const historyRows = useMemo(() => moveGroups(game), [game]);
  const legalMoves = selected ? game.moves({ square: selected, verbose: true }) : [];
  const selectedMoves = legalMoves.map(move => move.to);
  const visibleBoard = useMemo(() => {
    const rows = game.board().map((row, r) => row.map((piece, c) => ({ piece, square: `${'abcdefgh'[c]}${8 - r}` })));
    if (orientation === 'black') return rows.reverse().map(row => row.reverse());
    return rows;
  }, [game, orientation]);

  const updateProfile = useCallback((patch) => setProfile(previous => ({ ...previous, ...patch })), []);

  function disconnectOnline() {
    if (socketRef.current) {
      socketRef.current.emit('cancel-match');
      if (roomCode) socketRef.current.emit('leave-room');
    }
    setMatchmaking(false); setOnlineMatchType('private'); setRoomCode(''); setChat([]);
    setOpponentName('Waiting for player'); myColorRef.current = 'w'; setClockStarted(false);
  }

  function resetBoard(nextMode = gameMode) {
    engineRunRef.current += 1;
    activeGameRef.current = true;
    stopEngine();
    const newGame = createRecordedGame({ white: profile.name || 'Player', black: nextMode === 'ai' ? 'Arena Engine' : 'Black Player', timeControl });
    setGame(newGame); gameRef.current = newGame;
    setSelected(null); setPendingPromotion(null); setThinking(false); setEngineStatus('Ready'); setEngineError('');
    setWinner(''); setGameMessage(''); setClocks({ white: activeTime.seconds, black: activeTime.seconds });
    setClockStarted(false); switchActiveClockSide('white'); clockExpiredRef.current = false; completedGameRef.current = '';
    setOrientation(nextMode === 'online' && myColor === 'b' ? 'black' : 'white');
  }

  function startGame(nextMode) {
    activeGameRef.current = true;
    if (nextMode !== 'online') disconnectOnline();
    setGameMode(nextMode);
    resetBoard(nextMode);
    setPage('game');
    if (nextMode === 'online') setGameMessage('Private room');
  }

  function recordFinishedGame(finalGame, explicitWinner = '', onlineStats = null) {
    const fingerprint = `${gameMode}:${finalGame.fen()}:${finalGame.history().join(',')}:${explicitWinner}`;
    if (completedGameRef.current === fingerprint) return;
    completedGameRef.current = fingerprint;
    activeGameRef.current = false;
    engineRunRef.current += 1;
    stopEngine();
    setThinking(false);
    const didWin = explicitWinner ? explicitWinner === 'Win' : finalGame.isCheckmate() && (gameMode === 'online' ? (myColor === 'w' ? finalGame.turn() === 'b' : finalGame.turn() === 'w') : finalGame.turn() === 'b');
    const didDraw = explicitWinner ? explicitWinner === 'Draw' : (finalGame.isDraw() || finalGame.isStalemate());
    playChessSound(profile.sound, 'result');
    const historyResult = explicitWinner || (finalGame.isDraw() || finalGame.isStalemate() ? 'Draw' : finalGame.isCheckmate() ? (gameMode === 'online' ? (myColor === 'w' ? (finalGame.turn() === 'b' ? 'Win' : 'Loss') : (finalGame.turn() === 'w' ? 'Win' : 'Loss')) : (finalGame.turn() === 'b' ? 'Win' : 'Loss')) : 'Loss');
    finalGame.header('Result', historyResult === 'Win' ? (gameMode === 'online' && myColor === 'b' ? '0-1' : '1-0') : historyResult === 'Loss' ? (gameMode === 'online' && myColor === 'b' ? '1-0' : '0-1') : '1/2-1/2');
    const historyItem = {
      id: `${Date.now()}`, date: new Date().toISOString(), mode: gameMode === 'online' ? (onlineMatchType === 'public' ? 'online' : 'friend') : gameMode,
      result: didDraw ? 'Draw' : didWin ? 'Win' : 'Loss', pgn: finalGame.pgn(),
      moves: finalGame.history().length, finalFen: finalGame.fen()
    };
    const rewardDate = new Date().toISOString().slice(0, 10);
    const aiRewardEligible = gameMode === 'ai' && (finalGame.isGameOver() || ['Win', 'Loss', 'Draw'].includes(explicitWinner));
    const currentAiRewardGames = profile.aiRewardDate === rewardDate ? (Number(profile.aiRewardGames) || 0) : 0;
    const aiXpAwarded = aiRewardEligible && currentAiRewardGames < DAILY_AI_XP_GAME_LIMIT
      ? getAiXpReward(historyItem.result.toLowerCase()) : 0;
    setProfile(previous => ({
      ...previous,
      wins: onlineStats?.wins ?? previous.wins + (historyItem.result === 'Win' ? 1 : 0),
      losses: onlineStats?.losses ?? previous.losses + (historyItem.result === 'Loss' ? 1 : 0),
      draws: onlineStats?.draws ?? previous.draws + (historyItem.result === 'Draw' ? 1 : 0),
      rating: onlineStats?.rating ?? previous.rating,
      practiceXp: (Number(previous.practiceXp) || 0) + aiXpAwarded,
      aiRewardDate: aiRewardEligible ? rewardDate : previous.aiRewardDate,
      aiRewardGames: aiRewardEligible ? Math.min(DAILY_AI_XP_GAME_LIMIT, currentAiRewardGames + 1) : (previous.aiRewardGames || 0),
      gems: previous.gems + (historyItem.result === 'Win' ? 20 : historyItem.result === 'Draw' ? 8 : 3),
      history: [historyItem, ...previous.history].slice(0, 40)
    }));
    if (onlineStats) setServerPlayer(onlineStats);
    setWinner(historyItem.result);
    const resultMessage = historyItem.result === 'Win' ? 'Victory.' : historyItem.result === 'Draw' ? 'Game drawn.' : 'Game complete. Review your moves and try again.';
    const xpMessage = gameMode === 'ai'
      ? (aiXpAwarded > 0
        ? ` Kingdom XP +${aiXpAwarded}.`
        : aiRewardEligible ? ' Daily AI Kingdom XP limit reached.' : ' No AI XP: the game was not completed on the board.')
      : '';
    setGameMessage(`${resultMessage}${xpMessage} Cosmetic gems are separate from your competitive rating.`);
  }

  recordFinishedGameRef.current = recordFinishedGame;

  function finishByResignation() {
    if (game.isGameOver()) return;
    if (gameMode === 'online') { socketRef.current?.emit('resign', { room: roomCode }); return; }
    recordFinishedGame(game, 'Loss');
  }

  useEffect(() => {
    if (!clockStarted || gameMode === 'online' || winner) return undefined;
    clockLastTickRef.current = Date.now();
    const interval = setInterval(() => {
      if (clockExpiredRef.current) return;
      const now = Date.now();
      const elapsedMs = Math.max(0, now - clockLastTickRef.current);
      clockLastTickRef.current = now;
      const side = activeClockSideRef.current;
      clockRemainderMsRef.current += elapsedMs;
      const elapsedSeconds = Math.floor(clockRemainderMsRef.current / 1000);
      if (elapsedSeconds < 1) return;
      clockRemainderMsRef.current -= elapsedSeconds * 1000;
      setClocks(previous => {
        const nextValue = Math.max(0, previous[side] - elapsedSeconds);
        if (nextValue === 0 && !clockExpiredRef.current) {
          clockExpiredRef.current = true;
          queueMicrotask(() => recordFinishedGameRef.current?.(gameRef.current, side === 'white' ? 'Loss' : 'Win'));
        }
        return { ...previous, [side]: nextValue };
      });
    }, 100);
    return () => clearInterval(interval);
  }, [clockStarted, gameMode, winner]);

  async function askComputer(position) {
    if (!activeGameRef.current || gameRef.current.fen() !== position.fen()) return;
    const runId = ++engineRunRef.current;
    setThinking(true); setEngineStatus('Thinking'); setEngineError('');
    try {
      const effectiveSkill = Math.max(1, Math.min(20, Number(skill) || 8));
      const searchDepth = Math.max(8, Math.min(13, 8 + Math.round(effectiveSkill / 4)));
      const uci = await bestMove(position.fen(), effectiveSkill, searchDepth);
      if (runId !== engineRunRef.current || !activeGameRef.current || gameRef.current.fen() !== position.fen()) return;
      if (!uci || uci.length < 4) throw new Error('No engine move returned');
      const next = new Chess(position.fen());
      const made = next.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), ...(uci.length > 4 ? { promotion: uci[4] } : {}) });
      if (!made) throw new Error('Engine returned an illegal move');
      playChessSound(profile.sound, made.san?.includes('#') ? 'result' : made.san?.includes('+') ? 'check' : made.captured ? 'capture' : 'move');
      setGame(next); gameRef.current = next; switchActiveClockSide(next.turn() === 'w' ? 'white' : 'black'); setEngineStatus('Ready');
      if (next.isGameOver()) recordFinishedGame(next);
    } catch (error) {
      if (runId !== engineRunRef.current || !activeGameRef.current) return;
      setEngineStatus('Unavailable'); setEngineError(error?.message || 'Engine failed to start');
      notify('AI engine could not start. Check the engine files and retry.');
    } finally { if (runId === engineRunRef.current) setThinking(false); }
  }

  function performMove(from, to, promotion = 'q') {
    if (game.isGameOver() || winner || thinking) return;
    if (gameMode === 'ai' && game.turn() !== 'w') return;
    if (gameMode === 'online' && (game.turn() !== myColor || opponentName === 'Waiting for player')) return;
    const next = new Chess(game.fen());
    let move;
    try { move = next.move({ from, to, promotion }); } catch { return; }
    if (!move) return;
    playChessSound(profile.sound, move.san?.includes('#') ? 'result' : move.san?.includes('+') ? 'check' : move.captured ? 'capture' : 'move');
    setGame(next); gameRef.current = next; switchActiveClockSide(next.turn() === 'w' ? 'white' : 'black'); setSelected(null); setPendingPromotion(null);
    if (!clockStarted) setClockStarted(true);
    if (gameMode !== 'online' && activeTime.increment > 0) {
      const moverClock = game.turn() === 'w' ? 'white' : 'black';
      setClocks(previous => ({ ...previous, [moverClock]: previous[moverClock] + activeTime.increment }));
    }
    if (gameMode === 'online') socketRef.current?.emit('move', { room: roomCode, from, to, promotion });
    if (next.isGameOver()) {
      if (gameMode === 'online') setGameMessage('Final move sent. Waiting for the game server to confirm the result…');
      else recordFinishedGame(next);
      return;
    }
    if (gameMode === 'ai' && next.turn() === 'b') setTimeout(() => askComputer(next), 180);
  }

  function onSquareClick(square) {
    if (thinking || winner || game.isGameOver()) return;
    if (gameMode === 'ai' && game.turn() !== 'w') return;
    if (gameMode === 'online' && game.turn() !== myColor) return;
    if (gameMode === 'online' && opponentName === 'Waiting for player') { notify('Waiting for your opponent to join the room.'); return; }
    const piece = game.get(square);
    if (selected && selectedMoves.includes(square)) {
      const candidate = legalMoves.find(move => move.to === square);
      if (candidate?.flags?.includes('p')) {
        setPendingPromotion({ from: selected, to: square });
      } else performMove(selected, square);
      return;
    }
    if (piece && piece.color === game.turn()) setSelected(square);
    else setSelected(null);
  }

  function startFreshGame() {
    if (!winner && game.history().length > 0 && !window.confirm('Start a new game and discard this unfinished match?')) return;
    resetBoard(gameMode);
  }

  function undoMove() {
    if (gameMode === 'online' || game.history().length === 0 || thinking || winner) return;
    engineRunRef.current += 1;
    const next = new Chess(game.fen());
    next.undo();
    if (gameMode === 'ai' && next.turn() === 'b' && next.history().length) next.undo();
    setGame(next); gameRef.current = next; switchActiveClockSide(next.turn() === 'w' ? 'white' : 'black'); setSelected(null); setWinner(''); setGameMessage(''); completedGameRef.current = '';
    stopEngine(); setEngineStatus('Ready'); setClockStarted(next.history().length > 0); clockExpiredRef.current = false;
  }

  function applyRoomConnection(data, resumed = false) {
    const state = data.state || data;
    const fen = state.fen || data.fen;
    setMatchmaking(false);
    setRoomCode(data.room || state.room);
    setOnlineMatchType(data.matchType === 'public' || state.matchType === 'public' ? 'public' : 'private');
    setMyColor(data.color); myColorRef.current = data.color;
    completedGameRef.current = '';
    setOpponentName(data.opponent || 'Waiting for player');
    if (fen) { const joinedGame = new Chess(fen); setGame(joinedGame); gameRef.current = joinedGame; }
    if (state.clock) setClocks({ white: Math.ceil(state.clock.wMs / 1000), black: Math.ceil(state.clock.bMs / 1000) });
    setClockStarted(Boolean(state.started));
    if (state.timeControl) setTimeControl(state.timeControl);
    setGameMode('online'); setPage('game'); setWinner('');
    setGameMessage(resumed ? 'Connection restored. Game state synchronised with the server.' : 'Online game connected. Server controls the clock and legal moves.');
    setOrientation(data.color === 'b' ? 'black' : 'white');
    if (resumed) notify('Reconnected to your game.');
    else notify(`Joined room ${data.room}`);
  }

  function getSocket() {
    if (socketRef.current) return socketRef.current;
    const session = sessionRef.current;
    if (!session?.token) {
      ensurePlayerSession().then(() => { if (page === 'online') getSocket(); }).catch(() => notify('Multiplayer server is unavailable. Check the server URL.'));
      return null;
    }
    if (!API) {
      setOnlineConnected(false); setSessionStatus('offline');
      setMultiplayerError('Multiplayer server URL is missing. Configure VITE_MULTIPLAYER_URL with your public HTTPS server address, then rebuild the APK.');
      notify('Multiplayer server URL is not configured.');
      return null;
    }
    const socket = io(API, {
      auth: { token: session.token },
      transports: ['websocket', 'polling'], timeout: 2000,
      reconnection: true, reconnectionAttempts: Infinity,
      reconnectionDelay: 1000, reconnectionDelayMax: 8000
    });
    socketRef.current = socket;
    socket.on('connect', () => { setOnlineConnected(true); setSessionStatus('ready'); setMultiplayerError(''); });
    socket.on('disconnect', () => { setOnlineConnected(false); });
    socket.on('arena-stats', stats => {
      if (stats && typeof stats.onlinePlayers === 'number') {
        setArenaStats({
          onlinePlayers: stats.onlinePlayers,
          queuedPlayers: stats.queuedPlayers || 0,
          activeGames: stats.activeGames || 0
        });
      }
    });
    socket.on('connect_error', error => {
      setOnlineConnected(false); setSessionStatus('offline');
      setMultiplayerError(`Cannot reach ${API}. ${error?.message || 'Check the server and network.'}`);
      notify(error?.message === 'Unauthorized player session.' ? 'Player session expired. Reopen the app to reconnect.' : 'Could not reach the multiplayer server.');
    });
    socket.on('authenticated', data => { if (data.player) setServerPlayer(data.player); });
    socket.on('matchmaking-queued', () => { setMatchmaking(true); notify('Searching for an opponent…'); });
    socket.on('matchmaking-cancelled', () => setMatchmaking(false));
    socket.on('room-joined', data => applyRoomConnection(data, false));
    socket.on('room-resumed', data => applyRoomConnection(data, true));
    socket.on('player-joined', data => { setOpponentName(data.name || 'Opponent'); notify('Your opponent joined the room.'); });
    socket.on('room-presence', data => {
      const syncedGame = new Chess(data.fen); setGame(syncedGame); gameRef.current = syncedGame;
      const rival = data.players?.find(item => item.color !== myColorRef.current);
      if (rival) setOpponentName(!rival.connected && data.started ? `${rival.name} · reconnecting` : rival.name);
      if (data.clock) setClocks({ white: Math.ceil(data.clock.wMs / 1000), black: Math.ceil(data.clock.bMs / 1000) });
      setClockStarted(Boolean(data.started));
    });
    socket.on('state', data => {
      const serverGame = new Chess(data.fen); setGame(serverGame); gameRef.current = serverGame;
      if (data.clock) setClocks({ white: Math.ceil(data.clock.wMs / 1000), black: Math.ceil(data.clock.bMs / 1000) });
      setClockStarted(Boolean(data.started));
    });
    socket.on('clock', data => {
      setClocks({ white: Math.ceil(data.wMs / 1000), black: Math.ceil(data.bMs / 1000) });
      setClockStarted(Boolean(data.started));
    });
    socket.on('chat', message => setChat(previous => [...previous.slice(-39), message]));
    socket.on('game-ended', data => {
      const playerId = sessionRef.current?.playerId;
      const onlineStats = playerId ? data.playerStats?.[playerId] : null;
      const outcome = data.winnerColor ? (data.winnerColor === myColorRef.current ? 'Win' : 'Loss') : 'Draw';
      recordFinishedGameRef.current?.(gameRef.current, outcome, onlineStats);
      const ratingDelta = playerId ? data.ratingChanges?.[playerId] : undefined;
      const rankedXpAward = playerId ? (data.rankedXpAwards?.[playerId] || 0) : 0;
      const rankedResultText = data.rated
        ? ` Arena Rating ${ratingDelta === undefined ? 'updated' : `${ratingDelta >= 0 ? '+' : ''}${ratingDelta}`}. Kingdom XP +${rankedXpAward}${rankedXpAward === 0 ? ' (daily reward limit reached)' : ''}.`
        : ' Friend match: no Arena Rating or Kingdom XP changes.';
      setGameMessage(`${data.message || 'The game has ended.'}${rankedResultText}`);
      const token = sessionRef.current?.token;
      if (token) {
        const headers = { Authorization: `Bearer ${token}` };
        Promise.all([
          fetch(`${API}/api/matches?limit=20`, { headers }).then(response => response.ok ? response.json() : null),
          fetch(`${API}/api/leaderboard`).then(response => response.ok ? response.json() : null)
        ]).then(([matchData, rankingData]) => {
          if (matchData?.matches) setServerMatches(matchData.matches);
          if (rankingData?.players) setServerLeaderboard(rankingData.players);
        }).catch(() => {});
      }
    });
    socket.on('draw-offer', data => { const accept = window.confirm(`${data.from || 'Your opponent'} offers a draw. Accept?`); socket.emit('draw-response', { room: data.room, accept }); });
    socket.on('draw-offer-sent', () => notify('Draw offer sent to your opponent.'));
    socket.on('draw-declined', () => notify('Your opponent declined the draw.'));
    socket.on('rematch-status', data => notify(data.accepted === 1 ? 'Rematch requested. Waiting for your opponent.' : 'Both players ready.'));
    socket.on('rematch-started', () => { activeGameRef.current = true; setWinner(''); setGameMessage('Rematch started'); completedGameRef.current = ''; setClockStarted(true); });
    socket.on('room-error', error => {
      if (error?.state?.fen || error?.fen) {
        const syncedGame = new Chess(error.state?.fen || error.fen); setGame(syncedGame); gameRef.current = syncedGame;
        if (error.state?.clock) setClocks({ white: Math.ceil(error.state.clock.wMs / 1000), black: Math.ceil(error.state.clock.bMs / 1000) });
      }
      notify(error.message || 'Room error.');
    });
    return socket;
  }
  function retryMultiplayerConnection() {
    ensurePlayerSession().then(() => getSocket()).catch(() => notify('Multiplayer server is still unavailable. Check the configured server URL.'));
  }

  function findOnlineMatch() {
    const socket = getSocket();
    if (!socket) return;
    const send = () => socket.emit('find-match', { timeControl });
    if (socket.connected) send(); else socket.once('connect', send);
  }
  function cancelOnlineMatch() {
    socketRef.current?.emit('cancel-match');
    setMatchmaking(false);
  }

  function createRoom() {
    const socket = getSocket();
    if (!socket) return;
    const create = () => socket.emit('create-room', { timeControl });
    if (socket.connected) create(); else socket.once('connect', create);
  }
  function joinRoom() {
    const code = roomInput.trim().toUpperCase();
    if (!/^[A-Z0-9]{8}$/.test(code)) { notify('Enter the full 8-character room code.'); return; }
    const socket = getSocket();
    if (!socket) return;
    const join = () => socket.emit('join-room', { room: code });
    if (socket.connected) join(); else socket.once('connect', join);
  }
  function sendChat() {
    const message = chatText.trim();
    if (!message || !roomCode) return;
    socketRef.current?.emit('chat', { room: roomCode, text: message }); setChatText('');
  }

  async function copyRoomInvite() {
    if (!roomCode) return;
    try { await navigator.clipboard.writeText(roomCode); notify(`Invite code ${roomCode} copied.`); }
    catch { notify(`Share this invite code: ${roomCode}`); }
  }

  function leaveActiveGame(nextPage = 'home') {
    activeGameRef.current = false;
    engineRunRef.current += 1;
    stopEngine();
    setThinking(false);
    setClockStarted(false);
    if (gameMode === 'online') disconnectOnline();
    setPage(nextPage);
  }

  function navigateTo(nextPage) {
    if (page === 'online' && nextPage !== 'online' && matchmaking) cancelOnlineMatch();
    if (page === 'game' && nextPage !== 'game' && activeGameRef.current && !winner && game.history().length > 0) {
      const confirmed = window.confirm(gameMode === 'online' ? 'Leave this online match? The server will record this as a resignation.' : 'Leave this unfinished match? The current game will be discarded.');
      if (!confirmed) return;
    }
    if (page === 'game' && nextPage !== 'game') leaveActiveGame(nextPage);
    else setPage(nextPage);
    setMobileMenu(false);
  }

  function exportLocalData() {
    const payload = {
      product: 'Chess Knockz — Duel Arena',
      exportedAt: new Date().toISOString(),
      scope: 'This-device profile only; no server account data is included.',
      profile
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = `chess-knockz-profile-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link); link.click(); link.remove(); URL.revokeObjectURL(url);
    notify('Local profile export created.');
  }

  const activePuzzle = puzzleBank[puzzleIndex] || null;
  function loadPuzzle(index) {
    const item = puzzleBank[index];
    if (!item) return;
    try {
      const game = new Chess(item.fen);
      setPuzzleIndex(index); setPuzzleGame(game); setPuzzleSelected(null); setPuzzleFeedback('Find the best move.');
      setPuzzleSolved(false); setPuzzleSolutionIndex(0); setPuzzleHintLevel(0); setPuzzleAttempts(0);
    } catch { setPuzzleFeedback('This puzzle position could not be loaded. Choose another puzzle.'); }
  }
  function puzzleMatchesFilters(item, difficulty = puzzleFilter, theme = puzzleTheme) {
    if (!item) return false;
    const rating = Number(item.rating) || 0;
    const tier = rating < 1000 ? 'Easy' : rating < 1500 ? 'Medium' : rating < 2000 ? 'Hard' : 'Expert';
    if (difficulty !== 'All' && tier !== difficulty) return false;
    const themes = Array.isArray(item.themes) ? item.themes : String(item.themes || '').split(' ');
    return theme === 'All' || themes.includes(theme);
  }
  function changePuzzleFilter(value) {
    setPuzzleFilter(value);
    const first = puzzleBank.findIndex(item => puzzleMatchesFilters(item, value, puzzleTheme));
    if (first >= 0) loadPuzzle(first);
  }
  function changePuzzleTheme(value) {
    setPuzzleTheme(value);
    const first = puzzleBank.findIndex(item => puzzleMatchesFilters(item, puzzleFilter, value));
    if (first >= 0) loadPuzzle(first);
  }
  function nextPuzzle() {
    if (!puzzleBank.length) return;
    const matching = puzzleBank.map((item, index) => ({ item, index })).filter(({ item }) => puzzleMatchesFilters(item));
    if (!matching.length) return;
    const current = matching.findIndex(entry => entry.index === puzzleIndex);
    loadPuzzle(matching[(current + 1) % matching.length].index);
  }
  function clickPuzzleSquare(square) {
    if (puzzleSolved || !activePuzzle) return;
    const moves = puzzleSelected ? puzzleGame.moves({ square: puzzleSelected, verbose: true }) : [];
    const piece = puzzleGame.get(square);
    if (puzzleSelected && moves.some(move => move.to === square)) {
      const candidate = moves.find(move => move.to === square);
      const uci = `${candidate.from}${candidate.to}${candidate.promotion || ''}`;
      const expected = activePuzzle.moves[puzzleSolutionIndex];
      if (uci === expected) {
        const next = new Chess(puzzleGame.fen());
        next.move({ from: candidate.from, to: candidate.to, promotion: candidate.promotion || 'q' });
        let nextIndex = puzzleSolutionIndex + 1;
        if (nextIndex < activePuzzle.moves.length) {
          const reply = activePuzzle.moves[nextIndex];
          const from = reply.slice(0, 2), to = reply.slice(2, 4), promotion = reply[4];
          try { next.move({ from, to, promotion: promotion || 'q' }); nextIndex += 1; } catch { /* validation script excludes malformed lines */ }
        }
        setPuzzleGame(next); setPuzzleSelected(null); setPuzzleSolutionIndex(nextIndex);
        if (nextIndex >= activePuzzle.moves.length || next.isCheckmate()) {
          setPuzzleSolved(true); setPuzzleFeedback('Puzzle solved! Excellent calculation.');
          if (!profile.completedPuzzles?.includes(activePuzzle.id)) {
            const difficulty = activePuzzle.rating < 1000 ? 'Easy' : activePuzzle.rating < 1500 ? 'Medium' : activePuzzle.rating < 2000 ? 'Hard' : 'Expert';
            const puzzleXp = getPuzzleXpReward(difficulty);
            updateProfile({ puzzlesSolved: profile.puzzlesSolved + 1, practiceXp: (Number(profile.practiceXp) || 0) + puzzleXp, gems: profile.gems + 15, completedPuzzles: [...(profile.completedPuzzles || []), activePuzzle.id] });
            notify(`Puzzle solved: +${puzzleXp} Kingdom XP and +15 gems.`);
          }
        } else setPuzzleFeedback('Correct. Find the next move in the combination.');
      } else { setPuzzleAttempts(value => value + 1); setPuzzleFeedback('Not the best move. Look for checks, captures and threats. Try again.'); setPuzzleSelected(null); }
      return;
    }
    if (piece && piece.color === puzzleGame.turn()) setPuzzleSelected(square); else setPuzzleSelected(null);
  }
  function hintPuzzle() {
    if (!activePuzzle || puzzleSolved) return;
    const move = activePuzzle.moves[puzzleSolutionIndex];
    if (!move) return;
    const from = move.slice(0, 2), to = move.slice(2, 4);
    const nextLevel = Math.min(3, puzzleHintLevel + 1);
    setPuzzleHintLevel(nextLevel);
    const hint = nextLevel === 1 ? `Hint 1: focus on the piece on ${from}.`
      : nextLevel === 2 ? `Hint 2: the key move targets the ${to[0]}-file.`
      : `Hint 3: try moving to ${move.slice(2, 4)}.`;
    setPuzzleFeedback(hint);
  }
  function resetPuzzle() { if (activePuzzle) loadPuzzle(puzzleIndex); else { setPuzzleGame(new Chess(dailyPuzzle.fen)); setPuzzleSelected(null); setPuzzleFeedback(''); setPuzzleSolved(false); } }

  function buyTheme(theme) {
    if (profile.unlockedThemes.includes(theme.id)) { updateProfile({ theme: theme.id }); return; }
    if (profile.gems < theme.price) { notify('Not enough gems yet. Solve puzzles or play matches to earn more.'); return; }
    updateProfile({ gems: profile.gems - theme.price, theme: theme.id, unlockedThemes: [...profile.unlockedThemes, theme.id] });
    notify(`${theme.name} board unlocked`);
  }

  const navItems = [
    { id: 'online', label: 'Battle online', icon: Wifi },
    { id: 'friend', label: 'Battle with Friend', icon: Users },
    { id: 'ai', label: 'Battle with AI', icon: Bot },
    { id: 'puzzles', label: 'Puzzles', icon: Target },
    { id: 'rankings', label: 'Rankings', icon: Trophy }
  ];
  const currentTheme = boardThemes.find(item => item.id === profile.theme) || boardThemes[0];

  return <div className={`app-shell ${profile.darkMode ? 'dark' : 'light'} ${page !== 'game' ? 'with-mobile-nav' : ''}`}>
    {splash && <div className="splash-screen"><div className="splash-emblem"><img src="/chess-knockz-logo-transparent.png" alt="Chess Knockz Duel Arena"/><i/><b/></div><div className="splash-tagline">THE ARENA IS YOURS</div><div className="splash-loading"><span/></div><div className="splash-tip"><small>QUICK CHESS TIP</small><b>{['Control the centre before attacking.','Develop your knights and bishops early.','Keep your king safe. Castle when it is sound.','Look for checks, captures and threats.'][splashTip]}</b></div><small className="splash-preparing">PREPARING YOUR ARENA</small></div>}
    <aside className={`sidebar ${mobileMenu ? 'open' : ''}`}>
      <button className="brand-lockup" onClick={() => navigateTo('home')}><span className="brand-shield"><img src="/chess-knockz-emblem.webp" alt=""/></span><span><b>CHESS KNOCKZ</b><small>DUEL ARENA</small></span></button>
      <div className="nav-label">CHOOSE YOUR BATTLE</div>
      <nav className="side-nav">{navItems.map(item => <button key={item.id} className={page === item.id ? 'active' : ''} onClick={() => (item.id === 'online' ? openOnline() : navigateTo(item.id))}><item.icon size={18}/><span>{item.label}</span>{item.id === 'puzzles' && <span className="nav-dot"/>}</button>)}</nav>

    </aside>

    <main className="main-area">
      <header className="topbar">
        <div className="topbar-leading">
          <button className="mobile-menu-button" onClick={() => setMobileMenu(!mobileMenu)} aria-label="Open navigation"><Menu size={20}/></button>
          <div className="breadcrumb"><span>DUEL ARENA</span><i>/</i>{page.replace('-', ' ').toUpperCase()}</div>
          <button className="mobile-player-chip" onClick={() => (accountMode === 'email' ? navigateTo('profile') : setAuthModalStep('signin'))} aria-label={`Open ${profile.name} profile`}>
            <span className="mobile-player-avatar">{(profile.name || 'G').slice(0, 1).toUpperCase()}</span>
            <span className="mobile-player-copy"><b>{profile.name || 'Guest Player'}</b><small>{serverPlayer ? `${Number(serverPlayer.rating).toLocaleString()} ARENA RATING` : 'UNRANKED · PLAY ONLINE'}</small></span>
          </button>
        </div>
        <div className="topbar-actions">
          <span className="streak-pill" title="Consecutive daily visits"><Flame size={14}/><b>{profile.streak || 0}</b></span>
          <button className="gem-pill" onClick={() => navigateTo('rewards')}><Gem size={16}/><b>{profile.gems.toLocaleString()}</b><small>GEMS</small><Plus size={14}/></button>
          <button className="icon-button" aria-label="Settings" onClick={() => navigateTo('settings')}><Settings size={18}/></button>
          <button className="top-avatar desktop-top-avatar" aria-label="Open profile" onClick={() => (accountMode === 'email' ? navigateTo('profile') : setAuthModalStep('signin'))}>{(profile.name || 'G').slice(0, 1).toUpperCase()}</button>
        </div>
      </header>

      {page === 'home' && <HomePage profile={profile} arenaStats={arenaStats} timeControl={timeControl} setTimeControl={setTimeControl} onOnline={openOnline} onFriend={() => navigateTo('friend')} onAI={() => navigateTo('ai')} onQuickAI={() => startGame('ai')} onPuzzle={() => navigateTo('puzzles')} onRankings={() => navigateTo('rankings')} />}
      {page === 'rankings' && <RankingsPage serverLeaderboard={serverLeaderboard} serverPlayer={serverPlayer} arenaStats={arenaStats} onBack={() => navigateTo('home')} onPlayOnline={openOnline} />}
      {page === 'online' && <BattleOnlinePage connected={onlineConnected} arenaStats={arenaStats} connectionError={multiplayerError} onRetry={retryMultiplayerConnection} searching={matchmaking} timeControl={timeControl} setTimeControl={setTimeControl} onFind={findOnlineMatch} onCancel={cancelOnlineMatch} onBack={() => navigateTo('home')} />}
      {page === 'friend' && <OnlinePage connected={onlineConnected} connectionError={multiplayerError} onRetry={retryMultiplayerConnection} timeControl={timeControl} setTimeControl={setTimeControl} roomInput={roomInput} setRoomInput={setRoomInput} onCreate={createRoom} onJoin={joinRoom} onBack={() => navigateTo('home')} />}
      {page === 'ai' && <AiSetupPage skill={skill} setSkill={setSkill} timeControl={timeControl} setTimeControl={setTimeControl} onStart={() => startGame('ai')} onBack={() => navigateTo('home')} />}
      {page === 'game' && <GamePage game={game} showMoveHints={profile.showMoveHints !== false} boardTheme={currentTheme.id} playerName={profile.name} onCopyRoomCode={copyRoomInvite} gameMode={gameMode} skill={skill} thinking={thinking} engineStatus={engineStatus} engineError={engineError} currentStatus={currentStatus} historyRows={historyRows} selected={selected} selectedMoves={selectedMoves} visibleBoard={visibleBoard} orientation={orientation} setOrientation={setOrientation} clocks={clocks} timeControl={timeControl} activeTime={activeTime} clockStarted={clockStarted} winner={winner} gameMessage={gameMessage} roomCode={roomCode} opponentName={opponentName} myColor={myColor} onlineMatchType={onlineMatchType} chat={chat} chatText={chatText} setChatText={setChatText} onChat={sendChat} onSquare={onSquareClick} onUndo={undoMove} onReset={() => gameMode === 'online' ? socketRef.current?.emit('rematch', { room: roomCode }) : startFreshGame()} onResign={finishByResignation} onBack={() => navigateTo('home')} onDraw={() => { if (gameMode === 'online') socketRef.current?.emit('offer-draw', { room: roomCode }); else if (window.confirm(gameMode === 'local' ? 'Do both players agree to end this local match as a draw?' : 'End this practice game and record it as a draw?')) { recordFinishedGame(game, 'Draw'); } }} onPromotion={piece => pendingPromotion && performMove(pendingPromotion.from, pendingPromotion.to, piece)} pendingPromotion={pendingPromotion} />}
      {page === 'puzzles' && <PuzzlePage puzzleGame={puzzleGame} puzzle={activePuzzle} bankCount={puzzleBank.length} loadError={puzzleLoadError} selected={puzzleSelected} solved={puzzleSolved} feedback={puzzleFeedback} onSquare={clickPuzzleSquare} onReset={resetPuzzle} onNext={nextPuzzle} onHint={hintPuzzle} attempts={puzzleAttempts} completedCount={profile.completedPuzzles?.length || 0} solvedCount={profile.puzzlesSolved || 0} difficultyFilter={puzzleFilter} themeFilter={puzzleTheme} themes={Array.from(new Set(puzzleBank.flatMap(item => Array.isArray(item.themes) ? item.themes : String(item.themes || '').split(' ')).filter(Boolean))).sort()} onDifficultyFilter={changePuzzleFilter} onThemeFilter={changePuzzleTheme} onHome={() => setPage('home')}/>}
      {page === 'profile' && <ProfilePage profile={profile} serverPlayer={serverPlayer} serverMatches={serverMatches} serverLeaderboard={serverLeaderboard} setProfile={updateProfile} name={profileName} setName={setProfileName} expanded={gameHistoryExpanded} setExpanded={setGameHistoryExpanded} />}
      {page === 'rewards' && <RewardsPage profile={profile} themes={boardThemes} onTheme={buyTheme} />}
      {page === 'settings' && <SettingsPage profile={profile} onChange={updateProfile} onBack={() => setPage('home')} onRewards={() => setPage('rewards')} onExport={exportLocalData} accountType={accountMode} onAccountSession={acceptAccountSession} onLogout={logoutAccount} />}
      <footer className="app-footer"><span>CHESS KNOCKZ</span><i>•</i> PLAY WITH PURPOSE <small>BUILD 0.5.3 · DUEL ARENA</small></footer>
    </main>
    {page !== 'game' && <nav className="mobile-bottom-nav" aria-label="Quick navigation">
      <button className={page === 'home' || ['online','friend','ai'].includes(page) ? 'active' : ''} onClick={() => navigateTo('home')}><House size={19}/><span>Arena</span></button>
      <button className={page === 'puzzles' ? 'active' : ''} onClick={() => navigateTo('puzzles')}><Target size={19}/><span>Puzzles</span></button>
      <button className={page === 'rankings' ? 'active' : ''} onClick={() => navigateTo('rankings')}><Trophy size={19}/><span>Rankings</span></button>
      <button className={page === 'profile' ? 'active' : ''} onClick={() => navigateTo('profile')}><UserRound size={19}/><span>Profile</span></button>
    </nav>}
    {mobileMenu && <button className="mobile-scrim" aria-label="Close menu" onClick={() => setMobileMenu(false)}/>}
    {pendingPromotion && <div className="modal-backdrop"><div className="promotion-modal"><div className="eyebrow">PAWN PROMOTION</div><h3>Choose your piece</h3><div className="promotion-options">{['q', 'r', 'b', 'n'].map(piece => <button key={piece} onClick={() => performMove(pendingPromotion.from, pendingPromotion.to, piece)}><img src={`/pieces/${game.turn()}-${piece}.webp`} alt={`${({ q: 'Queen', r: 'Rook', b: 'Bishop', n: 'Knight' })[piece]} promotion`}/><small>{({ q: 'Queen', r: 'Rook', b: 'Bishop', n: 'Knight' })[piece]}</small></button>)}</div></div></div>}
    {toast && <div className="toast"><Sparkles size={16}/>{toast}</div>}
    <AuthModals
      apiBase={API}
      step={authModalStep}
      onClose={() => setAuthModalStep(null)}
      onSessionReady={(data) => {
        acceptAccountSession(data);
        setAuthModalStep(null);
      }}
      onGuestContinue={() => {
        setAuthModalStep(null);
        navigateTo('online');
      }}
      onLogout={logoutAccount}
      initialPlayer={profile}
    />
  </div>;
}

function PageIntro({ eyebrow, title, description, action }) {
  return <div className="page-intro"><div><div className="eyebrow">{eyebrow}</div><h1>{title}</h1><p>{description}</p></div>{action}</div>;
}

function HomePage({ profile, arenaStats, timeControl, setTimeControl, onOnline, onFriend, onAI, onQuickAI, onPuzzle, onRankings }) {
  const quickClocks = TIME_CONTROLS.slice(0, 4);
  const selectedClock = TIME_CONTROLS.find(item => item.id === timeControl) || TIME_CONTROLS[2];
  const options = [
    { id: 'online', title: 'Battle online', detail: 'Find a live opponent and enter the Duel Arena.', eyebrow: 'LIVE MATCHMAKING', icon: Wifi, className: 'online', action: onOnline, actionText: 'Find a rival', badge: 'LIVE' },
    { id: 'friend', title: 'Battle with Friend', detail: 'Create a private room or join with an invite code.', eyebrow: 'PRIVATE DUEL', icon: Users, className: 'friend', action: onFriend, actionText: 'Invite a friend', badge: '1 VS 1' },
    { id: 'ai', title: 'Battle with AI', detail: 'Choose engine strength and your preferred clock.', eyebrow: 'AI ENGINE', icon: Bot, className: 'ai', action: onAI, actionText: 'Choose difficulty', badge: 'OFFLINE' },
    { id: 'puzzles', title: 'Puzzles', detail: 'Solve tactical positions to earn Kingdom XP and cosmetic gems.', eyebrow: 'DAILY TACTICS', icon: Target, className: 'puzzles', action: onPuzzle, actionText: 'Solve now', badge: 'DAILY' }
  ];
  return <div className="page-content home-page mobile-arena-home">
    <section className="home-hero arena-showcase">
      <div className="arena-showcase-head">
        <span className="hero-kicker"><span className="pulse-dot"/> YOUR DUEL ARENA</span>
        <span className="arena-profile-tag">{profile?.name || 'GUEST PLAYER'}</span>
      </div>
      <div className="arena-logo-stage">
        <span className="arena-logo-ring arena-logo-ring-cyan"/>
        <span className="arena-logo-ring arena-logo-ring-red"/>
        <img src="/chess-knockz-logo-transparent.png" alt="Chess Knockz — Duel Arena"/>
      </div>
      <div className="arena-showcase-copy">
        <h1>Choose your <em>next battle.</em></h1>
        <p>Four ways to play. One arena. Make every move count.</p>
      </div>
      <div className="arena-live-strip" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'center', margin: '10px 0 14px', fontSize: 13 }}>
        <span className="status-tag"><span className="green-dot"/> {arenaStats.onlinePlayers.toLocaleString()} ONLINE</span>
        <span className="status-tag">{arenaStats.queuedPlayers.toLocaleString()} IN QUEUE</span>
        <span className="status-tag">{arenaStats.activeGames.toLocaleString()} LIVE DUELS</span>
        <button type="button" className="text-button" onClick={onRankings}><Trophy size={14}/> View Rankings</button>
      </div>
      <div className="arena-quick-clock">
        <div className="arena-quick-clock-heading"><span>QUICK AI CLOCK</span><small>Start a practice match instantly</small></div>
        <div className="arena-clock-options" role="group" aria-label="Quick AI time control">
          {quickClocks.map(item => <button type="button" key={item.id} className={timeControl === item.id ? 'selected' : ''} aria-pressed={timeControl === item.id} onClick={() => setTimeControl(item.id)}><b>{item.id}</b><small>{item.label}</small></button>)}
        </div>
      </div>
      <button className="arena-quick-start" onClick={onQuickAI}><Zap size={17} fill="currentColor"/><span>QUICK AI BATTLE <small>{selectedClock.id} · {selectedClock.label}</small></span><ChevronRight size={18}/></button>
    </section>

    <div className="arena-mode-heading"><div><div className="eyebrow">THE FOUR ARENA MODES</div><h2>Pick your battle</h2></div><span>4 MODES</span></div>
    <div className="mode-cards mode-cards-four arena-mode-grid">{options.map(option => <button key={option.id} className={`mode-tile mode-${option.className} arena-mode-card`} onClick={option.action}>
      <div className="arena-mode-card-top"><div className="tile-icon"><option.icon size={21}/></div><span className="arena-mode-badge">{option.badge}</span></div>
      <span className="tile-label">{option.eyebrow}</span><h3>{option.title}</h3><p>{option.detail}</p>
      <span className="tile-cta">{option.actionText} <ChevronRight size={15}/></span>
      <span className="tile-watermark" aria-hidden="true">{option.id === 'online' ? '♞' : option.id === 'friend' ? '⚔' : option.id === 'ai' ? '♛' : '✦'}</span>
    </button>)}</div>
    <div className="arena-footnote"><ShieldCheck size={14}/> Ranked rating and ranked XP are server-saved. AI, puzzle and streak XP are stored on this device; gems are cosmetic only.</div>
  </div>;
}

function RankingsPage({ serverLeaderboard, serverPlayer, arenaStats, onBack, onPlayOnline }) {
  const myEntry = serverPlayer && serverLeaderboard?.find(player => player.id === serverPlayer.id);
  return <div className="page-content">
    <button className="back-button" onClick={onBack}><ArrowLeft size={16}/> Back to battles</button>
    <PageIntro
      eyebrow="GLOBAL ARENA RANKINGS"
      title="Top players & live arena."
      description="Live server counts and top players ranked by Arena Rating."
      action={<button className="primary-button" onClick={onPlayOnline}><Swords size={16}/> Play ranked</button>}
    />
    <div className="stat-grid rank-stat-grid">
      <div className="stat-card"><span>PLAYERS ONLINE</span><b>{arenaStats.onlinePlayers.toLocaleString()}</b><small>Connected to arena</small></div>
      <div className="stat-card"><span>IN MATCHMAKING</span><b>{arenaStats.queuedPlayers.toLocaleString()}</b><small>Waiting for rival</small></div>
      <div className="stat-card"><span>ACTIVE DUELS</span><b>{arenaStats.activeGames.toLocaleString()}</b><small>Live matches in progress</small></div>
      <div className="stat-card"><span>YOUR RANK</span><b>{myEntry ? `#${myEntry.rank}` : '—'}</b><small>{serverPlayer ? `${Number(serverPlayer.rating).toLocaleString()} Rating` : 'Play ranked to rank'}</small></div>
    </div>
    <section className="feature-panel online-profile-record">
      <div className="eyebrow">LEADERBOARD</div>
      <h3>Top 50 players by Arena Rating</h3>
      {serverLeaderboard?.length ? serverLeaderboard.map(player => (
        <div className="leaderboard-mini-row" key={player.id}>
          <span>#{player.rank}</span>
          <div className="leaderboard-player-name">
            <b>{player.name}</b>
            <small>{player.ratingDivision || getRatingDivision(player.rating).name} · {player.wins}W-{player.losses}L-{player.draws}D</small>
          </div>
          <strong>{Number(player.rating).toLocaleString()}</strong>
          <small>{(Number(player.rankedXp) || 0).toLocaleString()} XP</small>
        </div>
      )) : <div className="empty-state-small">No ranked players yet. Complete a public online match to appear on the leaderboard.</div>}
    </section>
  </div>;
}

function AiSetupPage({ skill, setSkill, timeControl, setTimeControl, onStart, onBack }) {
  return <div className="page-content"><button className="back-button" onClick={onBack}><ArrowLeft size={16}/> Back to battles</button><PageIntro eyebrow="BATTLE WITH AI" title="Choose your opponent." description="Set the engine strength and clock, then start your match." />
    <section className="setup-panel ai-setup-panel"><div className="setup-heading"><div><div className="eyebrow">OPPONENT STRENGTH</div><h3>Set the AI difficulty</h3></div><div className="skill-badge">{skill}<small>/ 20</small></div></div><input className="range-input" type="range" min="0" max="20" step="1" value={skill} onChange={event => setSkill(Number(event.target.value) || 0)}/><div className="range-captions"><span>Beginner</span><span>Club player</span><span>Expert</span></div><p className="setup-note"><ShieldCheck size={15}/> Difficulty controls engine strength; it is not a verified rating.</p></section>
    <section className="setup-panel time-panel"><div className="eyebrow">TIME CONTROL</div><h3>Choose your clock</h3><div className="time-choice-grid">{TIME_CONTROLS.map(item => <button key={item.id} className={timeControl === item.id ? 'chosen' : ''} onClick={() => setTimeControl(item.id)}><b>{item.id}</b><small>{item.label}</small></button>)}</div></section>
    <div className="start-match-row"><button className="primary-button large" onClick={onStart}><Swords size={18}/> Start AI battle <ChevronRight size={17}/></button></div>
  </div>;
}

function TimeControlPicker({ timeControl, setTimeControl }) {
  return <div className="online-time-picker"><div className="eyebrow">MATCH CLOCK</div><div className="time-choice-grid">{TIME_CONTROLS.map(item => <button key={item.id} className={timeControl === item.id ? 'chosen' : ''} onClick={() => setTimeControl(item.id)}><b>{item.id}</b><small>{item.label}</small></button>)}</div></div>;
}

function BattleOnlinePage({ connected, arenaStats, connectionError, onRetry, searching, timeControl, setTimeControl, onFind, onCancel, onBack }) {
  return <div className="page-content"><button className="back-button" onClick={onBack}><ArrowLeft size={16}/> Back to battles</button><PageIntro eyebrow="BATTLE ONLINE" title="Find your next rival." description={`Server-matched rated duels · ${arenaStats.onlinePlayers.toLocaleString()} players online · ${arenaStats.queuedPlayers.toLocaleString()} in queue · ${arenaStats.activeGames.toLocaleString()} active games.`} action={<span className={`status-tag ${connected ? '' : 'offline-tag'}`}><span className={connected ? 'green-dot' : 'amber-dot'}/>{connected ? `SERVER CONNECTED · ${arenaStats.onlinePlayers} ONLINE` : 'SERVER OFFLINE'}</span>}/>
    <section className={`matchmaking-card ${searching ? 'searching' : ''}`}><div className="matchmaking-orbit"><div className="matchmaking-emblem"><Swords size={44}/></div><i/><b/></div><div className="eyebrow">RANKED QUICK MATCH</div><h2>{searching ? 'Searching for an opponent…' : 'Ready for a real-time duel?'}</h2><p>{searching ? 'Your place is held in the selected clock queue. Keep the app connected while we find a close-rated opponent.' : 'Find another connected player using the same clock. Your rating is updated by the server when the game ends.'}</p><TimeControlPicker timeControl={timeControl} setTimeControl={setTimeControl}/>{searching ? <button className="secondary-button large" onClick={onCancel}><X size={17}/> Cancel search</button> : <button className="primary-button large" disabled={!connected} onClick={onFind}><Swords size={18}/> Find opponent <ChevronRight size={17}/></button>}{!connected && <div className="matchmaking-note"><small>{connectionError || 'Configure VITE_MULTIPLAYER_URL with the public HTTPS address of the deployed multiplayer server. Android cannot connect to the PC using localhost.'}</small><button className="secondary-button" onClick={onRetry}>Retry connection</button></div>}</section>
  </div>;
}

function OnlinePage({ connected, connectionError, onRetry, timeControl, setTimeControl, roomInput, setRoomInput, onCreate, onJoin, onBack }) {
  return <div className="page-content"><button className="back-button" onClick={onBack}><ArrowLeft size={16}/> Back to battles</button><PageIntro eyebrow="BATTLE WITH FRIEND" title="Challenge your friend." description="Create a private room and share its 8-character invite code, or join a friend’s room." />
    <div className="server-status-card"><span className={connected ? 'green-dot' : 'amber-dot'}/><div><b>{connected ? 'Connected to game server' : 'Server connection not established'}</b><small>{connected ? 'Private room actions are available.' : (connectionError || 'Set VITE_MULTIPLAYER_URL to the deployed public HTTPS multiplayer server. Android localhost points to the phone, not your PC.')}</small>{!connected && <button className="text-button" onClick={onRetry}>Retry <RotateCcw size={13}/></button>}</div><Wifi size={19}/></div>
    <TimeControlPicker timeControl={timeControl} setTimeControl={setTimeControl}/>
    <div className="online-action-grid"><article className="feature-panel online-action"><div className="tile-icon red-icon"><Plus size={22}/></div><div className="eyebrow">HOST A GAME</div><h3>Create a private room</h3><p>Get an 8-character invite code. Your friend joins from another device using the same deployed game server.</p><button className="primary-button" disabled={!connected} onClick={onCreate}>Create room <ChevronRight size={16}/></button></article><article className="feature-panel online-action"><div className="tile-icon blue-icon"><Users size={22}/></div><div className="eyebrow">JOIN A GAME</div><h3>Enter a room code</h3><p>Room codes are shared by the host. Both players must have network access to the same server.</p><input className="room-code-input" value={roomInput} onChange={event => setRoomInput(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8))} placeholder="ENTER 8-CHAR CODE" maxLength={8}/><button className="secondary-button full-width" disabled={roomInput.trim().length !== 8 || !connected} onClick={onJoin}>Join private duel <ChevronRight size={16}/></button></article></div>
    <div className="notice-line"><ShieldCheck size={16}/> Friend games are unranked. Clocks, rematches, chat and server-side legal move validation are supported.</div>
  </div>;
}

function ChessBoard({ board, selected, legalTargets, onSquare, orientation, theme = 'classic', interactive = true, lastMove }) {
  return <div className={`chessboard board-${theme} ${interactive ? '' : 'read-only'}`}>
    {board.map((row, rowIndex) => row.map(({ piece, square }, colIndex) => {
      const rank = orientation === 'black' ? rowIndex + 1 : 8 - rowIndex;
      const file = orientation === 'black' ? 'hgfedcba'[colIndex] : 'abcdefgh'[colIndex];
      const isLight = ((orientation === 'black' ? 7 - rowIndex : rowIndex) + (orientation === 'black' ? 7 - colIndex : colIndex)) % 2 === 0;
      return <button type="button" key={square} className={`board-square ${isLight ? 'light-square' : 'dark-square'} ${selected === square ? 'selected-square' : ''} ${legalTargets.includes(square) ? 'legal-square' : ''} ${lastMove?.includes(square) ? 'last-move-square' : ''}`} onClick={() => interactive && onSquare(square)} disabled={!interactive}>
        {colIndex === 0 && <span className="coordinate rank-coordinate">{rank}</span>}
        {rowIndex === 7 && <span className="coordinate file-coordinate">{file}</span>}
        {piece && <span className={`board-piece ${piece.color === 'w' ? 'white-piece' : 'black-piece'}`}><img src={`/pieces/${piece.color}-${piece.type}.webp`} alt={`${piece.color === 'w' ? 'White' : 'Black'} ${piece.type}`} draggable="false"/></span>}
        {legalTargets.includes(square) && !piece && <span className="legal-dot"/>}
        {legalTargets.includes(square) && piece && <span className="capture-ring"/>}
      </button>;
    }))}
  </div>;
}

function GamePage({ game, boardTheme = 'classic', playerName, onCopyRoomCode, gameMode, onlineMatchType = 'private', skill, thinking, engineStatus, engineError, currentStatus, historyRows, selected, selectedMoves, showMoveHints = true, visibleBoard, orientation, setOrientation, clocks, timeControl, activeTime, clockStarted, winner, gameMessage, roomCode, opponentName, myColor, chat, chatText, setChatText, onChat, onSquare, onUndo, onReset, onResign, onBack, onDraw, onPromotion, pendingPromotion }) {
  const lastMove = game.history({ verbose: true }).slice(-1)[0];
  const [showChat, setShowChat] = useState(false);
  const [showMoveList, setShowMoveList] = useState(false);
  const moveNumber = game.history().length;
  return <div className="page-content game-page"><div className="game-topline"><button className="back-button" onClick={onBack}><ArrowLeft size={16}/> Leave game</button>{gameMode === 'online' && onlineMatchType === 'private' && roomCode && <button className="secondary-button room-share-button" onClick={onCopyRoomCode}><Copy size={14}/> Copy invite</button>}<div className="game-mode-chip"><span className="pulse-dot"/>{gameMode === 'ai' ? 'ENGINE MATCH' : gameMode === 'online' ? onlineMatchType === 'public' ? 'ONLINE QUICK MATCH' : 'PRIVATE FRIEND DUEL' : 'LOCAL MATCH'}</div><button className="icon-button" onClick={() => setOrientation(orientation === 'white' ? 'black' : 'white')} title="Flip board">↻</button></div>
    <div className="game-workspace"><section className="board-section"><div className="opponent-strip"><span className="opponent-avatar">{gameMode === 'ai' ? '♞' : '♟'}</span><div><b>{gameMode === 'ai' ? 'Arena Engine' : gameMode === 'online' ? opponentName : 'Black player'}</b><small>{gameMode === 'ai' ? `Difficulty ${skill}/20` : gameMode === 'online' ? `${roomCode || 'Connecting'} · ${timeControl}` : 'Local opponent'}</small></div><div className={`clock ${(gameMode === 'online' ? game.turn() === (myColor === 'w' ? 'b' : 'w') : game.turn() === 'b') && clockStarted && !winner ? 'clock-active' : ''}`}>{formatClock(gameMode === 'online' && myColor === 'b' ? clocks.white : clocks.black)}</div></div>
      <ChessBoard board={visibleBoard} selected={selected} legalTargets={showMoveHints ? selectedMoves : []} onSquare={onSquare} orientation={orientation} theme={boardTheme} lastMove={lastMove ? [lastMove.from, lastMove.to] : []}/>
      <div className="opponent-strip bottom-player"><span className="opponent-avatar self-avatar">{gameMode === 'online' && myColor === 'b' ? 'B' : 'V'}</span><div><b>{gameMode === 'online' ? `You · ${myColor === 'w' ? 'White' : 'Black'}` : gameMode === 'local' ? 'White player' : 'You · White'}</b><small>{gameMode === 'online' ? playerName : 'Local profile'}</small></div><div className={`clock ${(gameMode === 'online' ? game.turn() === myColor : game.turn() === 'w') && clockStarted && !winner ? 'clock-active' : ''}`}>{formatClock(gameMode === 'online' && myColor === 'b' ? clocks.black : clocks.white)}</div></div>
      <div className="board-toolbar"><button onClick={onUndo} disabled={gameMode === 'online' || moveNumber === 0}><Undo2 size={15}/> Undo</button><button onClick={() => setOrientation(orientation === 'white' ? 'black' : 'white')}>↻ Flip</button><button onClick={onDraw}><Handshake size={15}/> Draw</button><button onClick={onResign}><Flag size={15}/> Resign</button><button onClick={onReset} disabled={gameMode === 'online' && !winner}><RotateCcw size={15}/>{gameMode === 'online' ? 'Rematch' : 'New game'}</button></div>
    </section>
    <aside className="game-sidebar"><section className="game-status-panel"><div className="eyebrow">POSITION STATUS</div><h2>{winner ? winner === 'Win' ? 'Victory!' : winner === 'Loss' ? 'Game over' : winner : currentStatus}</h2><p>{winner ? gameMessage : thinking ? 'The engine is calculating its response…' : game.isGameOver() ? 'This position is final.' : 'Look for checks, captures and threats before committing.'}</p><div className="engine-state"><span className={thinking ? 'amber-dot' : 'green-dot'}/>{thinking ? 'Computer is thinking' : engineStatus}</div>{engineError && <small className="error-note">{engineError}</small>}{winner && <button className="primary-button full-width" onClick={onReset}><RotateCcw size={16}/> Play again</button>}</section>
      {gameMode === 'ai' && <section className="game-side-panel"><div className="panel-title-row"><div><div className="eyebrow">ENGINE STRENGTH</div><h3>Difficulty</h3></div><Brain size={19}/></div><div className="side-skill">{skill}<small>/20</small></div><div className="side-note">Strength can be adjusted before a new match.</div></section>}
      <section className="game-side-panel moves-panel"><div className="panel-title-row"><div><div className="eyebrow">GAME RECORD</div><h3>Move history</h3></div><span className="move-count">{Math.ceil(moveNumber / 2)} moves · {moveNumber} plies</span></div><div className="move-table">{historyRows.length ? historyRows.slice(-12).map(row => <div className="move-line" key={row.number}><span>{row.number}.</span><b>{row.white}</b><b>{row.black}</b></div>) : <div className="empty-state-small">Your moves appear here as the game develops.</div>}</div><button className="subtle-action" onClick={() => setShowMoveList(!showMoveList)}>{showMoveList ? 'Hide' : 'Show'} complete notation <ChevronDown size={14}/></button>{showMoveList && <pre className="notation-box">{game.pgn() || 'No moves yet.'}</pre>}</section>
      {gameMode === 'online' && <section className="game-side-panel chat-panel"><div className="panel-title-row"><h3>Room chat</h3><MessageCircle size={17}/></div><div className="chat-messages">{chat.map((message, index) => <p key={`${index}-${message.text}`}><b>{message.name}:</b> {message.text}</p>)}</div><div className="chat-compose"><input value={chatText} onChange={event => setChatText(event.target.value)} onKeyDown={event => event.key === 'Enter' && onChat()} placeholder="Message your opponent" maxLength={200}/><button onClick={onChat}><ArrowRight size={15}/></button></div></section>}
      <div className="game-side-footer"><span><Clock3 size={14}/> {`${timeControl} ${activeTime.label}`} · server clock</span><span><Shield size={14}/> {gameMode === 'online' ? 'Server validated' : 'Standard chess rules'}</span></div>
    </aside></div>
    {pendingPromotion && <p className="notice-line promotion-hint">Choose a promotion piece from the dialog.</p>}
  </div>;
}

function PuzzlePage({ puzzleGame, puzzle, bankCount, loadError, selected, solved, feedback, onSquare, onReset, onNext, onHint, attempts, completedCount, solvedCount, difficultyFilter, themeFilter, themes: puzzleThemes, onDifficultyFilter, onThemeFilter, onHome }) {
  const board = puzzleGame.board().map((row, r) => row.map((piece, c) => ({ piece, square: `${'abcdefgh'[c]}${8-r}` })));
  const targets = selected ? puzzleGame.moves({ square: selected, verbose: true }).map(move => move.to) : [];
  const rating = puzzle?.rating || 0;
  const difficulty = rating < 1000 ? 'Easy' : rating < 1500 ? 'Medium' : rating < 2000 ? 'Hard' : 'Expert';
  const themes = (Array.isArray(puzzle?.themes) ? puzzle.themes : String(puzzle?.themes || '').split(' ')).filter(Boolean).slice(0, 4).join(' · ');
  return <div className="page-content"><PageIntro eyebrow="TACTICAL TRAINING LIBRARY" title="Train your instincts." description="Practice verified positions from the Lichess open puzzle database." action={<span className="difficulty-chip">{bankCount.toLocaleString()} PUZZLES</span>}/>
    <div className="puzzle-filter-row" aria-label="Puzzle filters">
      <div className="puzzle-difficulty-filters">{['All', 'Easy', 'Medium', 'Hard', 'Expert'].map(value => <button key={value} className={`filter-chip ${difficultyFilter === value ? 'active' : ''}`} onClick={() => onDifficultyFilter(value)}>{value}</button>)}</div>
      <label className="puzzle-theme-filter">Theme <select value={themeFilter} onChange={event => onThemeFilter(event.target.value)}><option value="All">All themes</option>{puzzleThemes.map(theme => <option value={theme} key={theme}>{theme.replace(/([A-Z])/g, ' $1')}</option>)}</select></label>
    </div>
    <div className="puzzle-layout"><section className="puzzle-board-card"><div className="puzzle-card-top"><div><div className="eyebrow">PUZZLE {puzzle?.id || 'LIBRARY'}</div><h3>{difficulty} · {rating ? `Rating ${rating}` : 'Daily challenge'}</h3></div><span className="puzzle-number">♟</span></div>
      <div className="puzzle-instruction"><Target size={17}/><span>{puzzle ? `Find the best continuation${themes ? ` · ${themes}` : ''}` : (loadError || 'Loading puzzle library…')}</span></div>
      <ChessBoard board={board} selected={selected} legalTargets={targets} onSquare={onSquare} orientation={puzzleGame.turn() === 'b' ? 'black' : 'white'} theme="classic"/>
      <div className={`puzzle-feedback ${solved ? 'success' : ''}`}>{solved ? <CheckCircle2 size={18}/> : <Lightbulb size={18}/>}<span>{feedback || 'Find the strongest forcing move: check, capture or threat.'}</span></div>
      <div className="puzzle-controls"><button className="secondary-button" onClick={onHint} disabled={!puzzle || solved}><Lightbulb size={15}/> Hint</button><button className="secondary-button" onClick={onReset}><RotateCcw size={15}/> Retry</button><button className="primary-button" onClick={onNext} disabled={!bankCount}>Next puzzle <ArrowRight size={14}/></button><button className="text-button" onClick={onHome}>Back</button></div>
    </section><aside className="puzzle-info-column"><div className="feature-panel puzzle-tip"><div className="tile-icon gold-icon"><Lightbulb size={21}/></div><div className="eyebrow">PUZZLE DETAILS</div><h3>{themes || 'Tactical calculation'}</h3><p>Look for checks, captures, loose pieces and king safety. The opponent's forced replies are played automatically and your full line is checked.</p></div><div className="feature-panel reward-panel"><div className="reward-gem"><Gem size={24}/></div><div className="eyebrow">REWARD</div><h3>Kingdom XP · 15 gems</h3><p>Rewards are granted once per puzzle ID on this local profile.</p></div><div className="feature-panel puzzle-progress"><div className="eyebrow">YOUR PUZZLE RECORD</div><h3>{completedCount.toLocaleString()} completed</h3><p>{solvedCount.toLocaleString()} lifetime solves · {attempts.toLocaleString()} wrong attempts this puzzle. Progress is stored on this device. Source: Lichess Open Database, CC0.</p></div></aside></div>
  </div>;
}

function ProfilePage({ profile, serverPlayer, serverMatches, serverLeaderboard, setProfile, name, setName, expanded, setExpanded }) {
  const [savedNotice, setSavedNotice] = useState(false);
  const rankedXp = Number(serverPlayer?.rankedXp) || 0;
  const practiceXp = Number(profile.practiceXp) || 0;
  const totalKingdomXp = rankedXp + practiceXp;
  const kingdomProgress = getKingdomProgress(totalKingdomXp);
  const arenaDivision = serverPlayer ? getRatingDivision(serverPlayer.rating) : null;
  const myLeaderboardEntry = serverPlayer && serverLeaderboard?.find(player => player.id === serverPlayer.id);
  function saveName() {
    const clean = name.trim().replace(/[<>]/g, '').slice(0, 24);
    if (clean.length < 2) return;
    setProfile({ name: clean }); setSavedNotice(true); setTimeout(() => setSavedNotice(false), 1800);
  }
  return <div className="page-content"><PageIntro eyebrow="PLAYER IDENTITY & PROGRESSION" title="Your place in the kingdom." description="Arena Rating measures competitive skill. Kingdom XP earns your royal title. Gems are only for cosmetics."/>
    <div className="profile-banner"><div className="profile-emblem">{(profile.name || 'G').slice(0, 1).toUpperCase()}</div><div><div className="eyebrow">CHESS KNOCKZ · DUEL ARENA</div><h2>{kingdomProgress.current.name} {profile.name}</h2><p>{serverPlayer ? `${Number(serverPlayer.rating).toLocaleString()} Arena Rating · ${arenaDivision.name} Division` : 'Not yet ranked · play a public online match to receive an Arena Rating'}</p></div><div className="profile-banner-rank"><Crown size={20}/><span>{kingdomProgress.current.name.toUpperCase()}</span><small>ROYAL TITLE</small></div></div>

    <section className="feature-panel profile-edit"><div className="eyebrow">DISPLAY NAME</div><h3>Choose your player name</h3><div className="profile-name-row"><input value={name} maxLength={24} onChange={event => setName(event.target.value)} placeholder="Enter a player name"/><button className="primary-button" onClick={saveName}>Save name <Check size={15}/></button></div>{savedNotice && <small className="saved-message">Name saved.</small>}</section>

    <div className="stat-grid rank-stat-grid">
      <div className="stat-card"><span>ARENA RATING</span><b>{serverPlayer ? Number(serverPlayer.rating).toLocaleString() : '—'}</b><small>{arenaDivision?.name || 'Unranked'}</small></div>
      <div className="stat-card"><span>KINGDOM XP</span><b>{totalKingdomXp.toLocaleString()}</b><small>{rankedXp.toLocaleString()} ranked · {practiceXp.toLocaleString()} practice</small></div>
      <div className="stat-card"><span>ONLINE WINS</span><b>{serverPlayer?.wins ?? '—'}</b><small>{serverPlayer ? `${serverPlayer.losses} losses · ${serverPlayer.draws} draws` : 'No ranked record yet'}</small></div>
      <div className="stat-card"><span>GLOBAL RANK</span><b>{myLeaderboardEntry ? `#${myLeaderboardEntry.rank}` : '—'}</b><small>Top 50 Arena leaderboard</small></div>
      <div className="stat-card"><span>GEMS</span><b>{profile.gems.toLocaleString()}</b><small>Cosmetic wallet only</small></div>
      <div className="stat-card"><span>DAILY STREAK</span><b>{profile.streak || 0}</b><small>+50 XP at each 7-day milestone</small></div>
    </div>

    <section className="feature-panel kingdom-progress-panel">
      <div className="kingdom-progress-heading"><div><div className="eyebrow">ROYAL JOURNEY</div><h3>{kingdomProgress.current.name}{kingdomProgress.next ? ` → ${kingdomProgress.next.name}` : ' · Highest title reached'}</h3><p>{kingdomProgress.next ? `${kingdomProgress.remainingXp.toLocaleString()} XP to your next royal title` : 'You have reached the Emperor title.'}</p></div><strong>{totalKingdomXp.toLocaleString()} <small>XP</small></strong></div>
      <div className="kingdom-progress-track"><span style={{ width: `${kingdomProgress.percent}%` }}/></div>
      <div className="kingdom-progress-meta"><span>{kingdomProgress.current.name} · {kingdomProgress.current.xp.toLocaleString()} XP</span><span>{kingdomProgress.next ? `${kingdomProgress.next.name} · ${kingdomProgress.next.xp.toLocaleString()} XP` : 'EMPEROR'}</span></div>
      <small className="progress-storage-note">Ranked XP is saved with your online guest profile. Practice XP is currently saved on this device.</small>
    </section>

    <section className="feature-panel rating-rules-panel">
      <div className="eyebrow">COMPETITIVE DIVISIONS</div><h3>Arena Rating ladder</h3>
      <div className="division-list">{RATING_DIVISIONS.map(division => <div className={`division-row ${arenaDivision?.name === division.name ? 'current' : ''}`} key={division.name}><b>{division.name}</b><span>{division.minimum.toLocaleString()}{Number.isFinite(division.maximum) ? `–${division.maximum.toLocaleString()}` : '+'}</span>{arenaDivision?.name === division.name && <small>YOUR DIVISION</small>}</div>)}</div>
      <p className="rating-explainer">All public Battle Online time controls share one Arena Rating. The server calculates each result using opponent ratings and a K-factor of 32. Friend rooms, AI games and puzzles never change this rating. This is a Chess Knockz rating, not a FIDE rating.</p>
    </section>

    <section className="feature-panel xp-rules-panel">
      <div className="eyebrow">HOW KINGDOM XP IS EARNED</div><h3>Progress rewards</h3>
      <div className="xp-reward-grid">
        <div><b>Ranked online</b><strong>Win +80 · Draw +60 · Loss +50 XP</strong><small>First 5 completed ranked games per UTC day earn XP. Rating changes continue after the XP limit.</small></div>
        <div><b>Battle with AI</b><strong>Win +25 · Draw/Loss +15 XP</strong><small>First 3 completed AI games per UTC day earn XP.</small></div>
        <div><b>Puzzles</b><strong>Easy +3 · Medium +5 · Hard +10 XP</strong><small>Each puzzle can award XP once per profile.</small></div>
        <div><b>Daily streak</b><strong>+50 XP at 7 consecutive active days</strong><small>Earn another milestone reward at 14, 21, 28 days and so on.</small></div>
      </div>
      <p className="rating-explainer">Defeats reduce Arena Rating according to the ELO calculation, but never remove Kingdom XP. Private friend matches do not award XP, to prevent arranged-match farming. Titles are earned only through XP and cannot be purchased.</p>
    </section>

    <section className="feature-panel online-profile-record"><div className="eyebrow">SERVER-SAVED MULTIPLAYER HISTORY</div><h3>Recent online games</h3>{serverMatches?.length ? serverMatches.slice(0, 8).map(match => {
      const isWhite = match.white?.id === serverPlayer?.id;
      const side = isWhite ? 'White' : 'Black';
      const outcome = match.result === '1/2-1/2' ? 'Draw' : (match.result === '1-0') === isWhite ? 'Win' : 'Loss';
      const rival = isWhite ? match.black?.name : match.white?.name;
      const ratingDelta = match.ratingChanges?.[serverPlayer?.id];
      const xpAward = match.rankedXpAwards?.[serverPlayer?.id];
      return <div className="history-item" key={match.id}><div><b>{match.type === 'public' ? 'Ranked online' : 'Friend duel'} · {side} vs {rival || 'Opponent'}</b><small>{formatDate(match.completedAt)} · {match.timeControl} · {match.termination}{match.rated ? ` · Rating ${ratingDelta >= 0 ? '+' : ''}${ratingDelta ?? '—'} · +${xpAward ?? 0} XP` : ' · Unranked'}</small></div><span className={`history-result ${outcome.toLowerCase()}`}>{outcome}</span><button onClick={() => { navigator.clipboard?.writeText(match.pgn || ''); }} title="Copy PGN"><Copy size={15}/></button></div>;
    }) : <div className="empty-state-small">Your completed multiplayer matches will appear here after the first game.</div>}</section>

    <section className="feature-panel online-profile-record"><div className="eyebrow">GLOBAL ARENA RANKINGS</div><h3>Top players by Arena Rating</h3>{serverLeaderboard?.length ? serverLeaderboard.slice(0, 10).map(player => <div className="leaderboard-mini-row" key={player.id}><span>#{player.rank}</span><div className="leaderboard-player-name"><b>{player.name}</b><small>{player.ratingDivision || getRatingDivision(player.rating).name}</small></div><strong>{Number(player.rating).toLocaleString()}</strong><small>{player.wins}W</small></div>) : <div className="empty-state-small">Rankings will appear when players complete rated games.</div>}</section>

    <section className="feature-panel"><button className="expand-heading" onClick={() => setExpanded(!expanded)}><span><History size={17}/> Local practice history ({profile.history.length})</span>{expanded ? <Minus size={17}/> : <Plus size={17}/>}</button>{expanded && (profile.history.length ? profile.history.map(item => <div className="history-item" key={item.id}><div><b>{item.mode === 'ai' ? 'AI match' : item.mode === 'local' ? 'Pass & play' : item.mode === 'online' ? 'Online battle' : 'Friend duel'}</b><small>{formatDate(item.date)} · {item.moves} half-moves</small></div><span className={`history-result ${item.result.toLowerCase()}`}>{item.result}</span><button onClick={() => { navigator.clipboard?.writeText(item.pgn || ''); }} title="Copy PGN"><Copy size={15}/></button></div>) : <div className="empty-state-small">No local practice matches yet.</div>)}</section>
  </div>;
}

function RewardsPage({ profile, themes, onTheme }) {
  return <div className="page-content"><PageIntro eyebrow="COSMETIC COLLECTION" title="Make the board yours." description="Earn gems through play and puzzles. Gems are currently cosmetic-only credits; no cash payouts, ad-revenue sharing or purchases are enabled." action={<span className="gem-balance"><Gem size={17}/>{profile.gems} gems</span>}/>
    <div className="reward-intro"><Gem size={23}/><div><b>Cosmetic rewards only</b><p>Board themes are stored locally. Your wallet has no cash value.</p></div></div>
    <div className="theme-grid">{themes.map(theme => {
      const unlocked = profile.unlockedThemes.includes(theme.id);
      return <article className={`theme-card ${profile.theme === theme.id ? 'active' : ''}`} key={theme.id}><div className="theme-preview" style={{ '--light-square': theme.light, '--dark-square': theme.dark }}>{Array.from({ length: 16 }, (_, i) => <span key={i} className={(Math.floor(i / 4) + i % 4) % 2 ? 'dark' : 'light'}/>)}</div><div className="theme-card-info"><div><h3>{theme.name}</h3><small>{unlocked ? 'Unlocked' : `${theme.price} gems`}</small></div>{profile.theme === theme.id ? <span className="equipped-tag"><Check size={13}/> Equipped</span> : <button className="theme-action" onClick={() => onTheme(theme)}>{unlocked ? 'Equip' : <><Gem size={13}/> Unlock</>}</button>}</div></article>;
    })}</div>
  </div>;
}

function AccountPanel({ accountType, onAccountSession, onLogout }) {
  const [mode, setMode] = useState('login');
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [name, setName] = useState(''); const [country, setCountry] = useState(''); const [chessLevel, setChessLevel] = useState('Beginner');
  const [busy, setBusy] = useState(false); const [message, setMessage] = useState('');
  async function submit(event) {
    event.preventDefault(); setBusy(true); setMessage('');
    try {
      const response = await fetch(`${API}/api/auth/${mode === 'register' ? 'register' : 'login'}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, name, country, chessLevel }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Account request failed.');
      onAccountSession(data); setPassword(''); setMessage(mode === 'register' ? 'Account created. You are signed in.' : 'Welcome back. Your account has been restored.');
    } catch (error) { setMessage(error.message); } finally { setBusy(false); }
  }
  return <section className="feature-panel account-panel"><div className="eyebrow">PLAYER ACCOUNT</div><h3>{accountType === 'email' ? 'Registered account' : 'Guest account'}</h3>
    {accountType === 'email' ? <><p>Your email account is connected. Sign out only when you choose; your server-side rating and match history remain saved.</p><button className="secondary-button" onClick={onLogout}>Log out</button></> : <>
      <p>Create an account to keep your Arena identity and multiplayer records when changing devices. Guest practice data stays local until a migration/sync feature is added.</p>
      <div className="choice-pair"><button type="button" className={mode === 'login' ? 'selected' : ''} onClick={() => {setMode('login');setMessage('');}}>Sign in</button><button type="button" className={mode === 'register' ? 'selected' : ''} onClick={() => {setMode('register');setMessage('');}}>Create account</button></div>
      <form className="account-form" onSubmit={submit}><label>Email<input type="email" autoComplete="email" required value={email} onChange={e=>setEmail(e.target.value)} placeholder="you@example.com"/></label><label>Password<input type="password" autoComplete={mode === 'register' ? 'new-password' : 'current-password'} minLength={10} required value={password} onChange={e=>setPassword(e.target.value)} placeholder="At least 10 characters"/></label>
      {mode === 'register' && <><label>Username<input required minLength={2} maxLength={24} value={name} onChange={e=>setName(e.target.value)} placeholder="Your chess name"/></label><label>Country<input value={country} onChange={e=>setCountry(e.target.value)} placeholder="Country"/></label><label>Chess level<select value={chessLevel} onChange={e=>setChessLevel(e.target.value)}><option>Beginner</option><option>Intermediate</option><option>Advanced</option><option>Expert</option></select></label></>}
      <button className="primary-button" disabled={busy} type="submit">{busy ? 'Please wait…' : mode === 'register' ? 'Create account' : 'Sign in'}</button></form>
      {message && <small className="saved-message">{message}</small>}
    </>}
  </section>;
}

function SettingsPage({ profile, onChange, onBack, onRewards, onExport, accountType, onAccountSession, onLogout }) {
  return <div className="page-content"><button className="back-button" onClick={onBack}><ArrowLeft size={16}/> Back to arena</button><PageIntro eyebrow="PREFERENCES" title="Set up your arena." description="Personalise the local app experience. These preferences are saved on this device."/>
    <section className="settings-list"><div className="settings-row"><div className="settings-icon">{profile.darkMode ? <Moon size={18}/> : <Sun size={18}/>}</div><div><b>Appearance</b><small>Choose the application colour mode</small></div><div className="choice-pair"><button className={profile.darkMode ? 'selected' : ''} onClick={() => onChange({ darkMode: true })}><Moon size={14}/> Dark</button><button className={!profile.darkMode ? 'selected' : ''} onClick={() => onChange({ darkMode: false })}><Sun size={14}/> Light</button></div></div><div className="settings-row"><div className="settings-icon">{profile.showMoveHints !== false ? <Target size={18}/> : <CircleHelp size={18}/>}</div><div><b>Possible-move indicators</b><small>Show legal destination dots and capture rings when selecting a piece</small></div><button className={`switch ${profile.showMoveHints !== false ? 'on' : ''}`} aria-pressed={profile.showMoveHints !== false} onClick={() => onChange({ showMoveHints: profile.showMoveHints === false })}><span/></button></div><div className="settings-row"><div className="settings-icon">{profile.sound ? <Volume2 size={18}/> : <VolumeX size={18}/>}</div><div><b>Sound effects</b><small>Toggle synthesized move, capture, check and result cues</small></div><button className={`switch ${profile.sound ? 'on' : ''}`} onClick={() => onChange({ sound: !profile.sound })}><span/></button></div><div className="settings-row"><div className="settings-icon"><Target size={18}/></div><div><b>Board theme</b><small>Current theme: {profile.theme}</small></div><button className="text-button" onClick={onRewards}>Change theme <ChevronRight size={15}/></button></div><div className="settings-row"><div className="settings-icon"><ShieldCheck size={18}/></div><div><b>Privacy and data</b><small>Guest identity, online rating and match results use the configured game server. Cosmetics and local practice data stay on this device.</small></div><button className="text-button" onClick={onExport}>Export profile <Download size={15}/></button></div></section>
    <AccountPanel accountType={accountType} onAccountSession={onAccountSession} onLogout={onLogout}/>
    <div className="notice-line"><CircleHelp size={16}/> Email/password accounts are stored on your configured game server. Email verification and Google/Facebook OAuth require provider credentials and are not enabled in this build.</div>
  </div>;
}

export default App;
