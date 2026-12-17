import { useState, useRef, useEffect } from "react";
import {
  Mic,
  Square,
  RotateCcw,
  Volume2,
  Snail,
  BookOpen,
  MessageSquare,
  BarChart3,
  Trash2,
  Radio,
  Languages,
  CheckCircle2,
  Sparkles,
  Plus,
  Send,
  Download,
} from "lucide-react";

const VOICES_BY_LANGUAGE = {
  en: ["en-US-JennyNeural", "en-US-GuyNeural"],
  it: ["it-IT-ElsaNeural", "it-IT-DiegoNeural"],
};

const ANKI_CONNECT_URL = "http://127.0.0.1:8765";

export default function App() {
  const [activeTab, setActiveTab] = useState("chat"); // 'chat' | 'review' | 'stats'
  const [isRecording, setIsRecording] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [handsFree, setHandsFree] = useState(false);
  const [statusText, setStatusText] = useState("");

  const [messages, setMessages] = useState([]);
  const [translatedIds, setTranslatedIds] = useState({});
  const [expandedExplanations, setExpandedExplanations] = useState({});
  const [sendingAnkiId, setSendingAnkiId] = useState(null);
  const [sentAnkiIds, setSentAnkiIds] = useState({});

  const [scenario, setScenario] = useState("free");
  const [level, setLevel] = useState("intermediate");

  const [language, setLanguage] = useState(() => {
    try {
      const savedLang = localStorage.getItem("tutor_language");
      return savedLang === "it" ? "it" : "en";
    } catch {
      return "en";
    }
  });

  const [voice, setVoice] = useState(() => {
    try {
      const savedLang = localStorage.getItem("tutor_language") === "it" ? "it" : "en";
      const savedVoice = localStorage.getItem("tutor_voice");
      const validVoices = VOICES_BY_LANGUAGE[savedLang] || [];
      if (savedVoice && validVoices.includes(savedVoice)) {
        return savedVoice;
      }
      return validVoices[0] || "en-US-JennyNeural";
    } catch {
      return "en-US-JennyNeural";
    }
  });

  const [savedMistakes, setSavedMistakes] = useState(() => {
    try {
      const saved = localStorage.getItem("english_tutor_mistakes");
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const [stats, setStats] = useState(() => {
    try {
      const saved = localStorage.getItem("english_tutor_stats");
      return saved
        ? JSON.parse(saved)
        : {
            totalWords: 0,
            totalSeconds: 0,
            totalTurns: 0,
            perfectTurns: 0,
            daily: {},
          };
    } catch {
      return {
        totalWords: 0,
        totalSeconds: 0,
        totalTurns: 0,
        perfectTurns: 0,
        daily: {},
      };
    }
  });

  const mediaRecorderRef = useRef(null);
  const chunksRef = useRef([]);
  const handsFreeRef = useRef(false);
  const audioContextRef = useRef(null);
  const streamRef = useRef(null);
  const recordingStartTimeRef = useRef(null);
  const abortControllerRef = useRef(null);
  const currentAudioRef = useRef(null);

  // Refs sempre sincronizadas para evitar stale closure na Barra de Espaço e onstop
  const languageRef = useRef(language);
  const voiceRef = useRef(voice);
  const scenarioRef = useRef(scenario);
  const levelRef = useRef(level);

  useEffect(() => {
    languageRef.current = language;
    try {
      localStorage.setItem("tutor_language", language);
    } catch {}
  }, [language]);

  useEffect(() => {
    voiceRef.current = voice;
    try {
      localStorage.setItem("tutor_voice", voice);
    } catch {}
  }, [voice]);

  useEffect(() => {
    scenarioRef.current = scenario;
  }, [scenario]);

  useEffect(() => {
    levelRef.current = level;
  }, [level]);

  // Barge-in: interrompe a resposta ativa do AI (fetch pendente + áudio tocando)
  const cancelActiveResponse = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    const audio = currentAudioRef.current;
    if (audio) {
      audio.pause();
      audio.currentTime = 0;
      currentAudioRef.current = null;
    }
  };

  useEffect(() => {
    handsFreeRef.current = handsFree;
    if (handsFree && !isRecording && !isLoading) {
      startRecording(true);
    } else if (!handsFree && isRecording) {
      stopRecording(true);
    }
  }, [handsFree]);

  // Atalho na Barra de Espaço para gravar (Push-to-Talk ou toque rápido)
  useEffect(() => {
    let pressStartTime = 0;

    const handleKeyDown = (e) => {
      if (e.code !== "Space") return;
      if (activeTab !== "chat" || handsFree) return;

      const tag = e.target.tagName.toLowerCase();
      if (["input", "textarea", "select", "button"].includes(tag)) return;

      e.preventDefault();
      if (e.repeat || isLoading) return;

      if (!isRecording) {
        pressStartTime = Date.now();
        cancelActiveResponse();
        startRecording(false);
      } else {
        stopRecording(false);
      }
    };

    const handleKeyUp = (e) => {
      if (e.code !== "Space") return;
      if (activeTab !== "chat" || handsFree) return;

      const tag = e.target.tagName.toLowerCase();
      if (["input", "textarea", "select", "button"].includes(tag)) return;

      e.preventDefault();

      const heldDuration = Date.now() - pressStartTime;
      if (isRecording && heldDuration > 400) {
        stopRecording(false);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
    };
  }, [isRecording, isLoading, activeTab, handsFree]);

  useEffect(() => {
    localStorage.setItem(
      "english_tutor_mistakes",
      JSON.stringify(savedMistakes),
    );
  }, [savedMistakes]);

  useEffect(() => {
    localStorage.setItem("english_tutor_stats", JSON.stringify(stats));
  }, [stats]);

  const stopAudioMonitoring = () => {
    if (audioContextRef.current) {
      audioContextRef.current.close().catch(() => {});
      audioContextRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  };

  const getTodayKey = () => {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const day = String(now.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  };

  const updatePracticeStats = (spokenText, durationSeconds, hadCorrection) => {
    const words = spokenText
      .trim()
      .split(/\s+/)
      .filter((w) => w.length > 0).length;
    const today = getTodayKey();

    setStats((prev) => {
      const prevToday = prev.daily?.[today] || { words: 0, seconds: 0 };
      return {
        totalWords: prev.totalWords + words,
        totalSeconds:
          prev.totalSeconds + Math.max(1, Math.round(durationSeconds)),
        totalTurns: prev.totalTurns + 1,
        perfectTurns: prev.perfectTurns + (hadCorrection ? 0 : 1),
        daily: {
          ...prev.daily,
          [today]: {
            words: prevToday.words + words,
            seconds:
              prevToday.seconds + Math.max(1, Math.round(durationSeconds)),
          },
        },
      };
    });
  };

  const startRecording = async (isAutoMode = false) => {
    // Barge-in: interrompe qualquer resposta ativa antes de ouvir o usuário
    cancelActiveResponse();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      const mediaRecorder = new MediaRecorder(stream);
      mediaRecorderRef.current = mediaRecorder;
      chunksRef.current = [];
      recordingStartTimeRef.current = Date.now();

      let hasSpoken = false;
      let silenceStart = null;
      const SILENCE_THRESHOLD = 15;
      const SILENCE_DURATION = 1800;

      if (isAutoMode) {
        const audioContext = new AudioContext();
        audioContextRef.current = audioContext;
        const source = audioContext.createMediaStreamSource(stream);
        const analyser = audioContext.createAnalyser();
        analyser.fftSize = 512;
        source.connect(analyser);
        const dataArray = new Uint8Array(analyser.frequencyBinCount);

        setStatusText("🎧 Hands-Free ativo: pode falar quando quiser...");

        const checkVolume = () => {
          if (!handsFreeRef.current || mediaRecorder.state !== "recording")
            return;
          analyser.getByteFrequencyData(dataArray);
          const avg = dataArray.reduce((a, b) => a + b, 0) / dataArray.length;

          if (avg > SILENCE_THRESHOLD) {
            if (!hasSpoken) {
              recordingStartTimeRef.current = Date.now();
            }
            hasSpoken = true;
            silenceStart = null;
            setStatusText("🗣️ Ouvindo você...");
          } else if (hasSpoken) {
            if (!silenceStart) {
              silenceStart = Date.now();
            } else if (Date.now() - silenceStart > SILENCE_DURATION) {
              setStatusText("⏳ Analisando sua frase...");
              mediaRecorder.stop();
              setIsRecording(false);
              stopAudioMonitoring();
              return;
            }
          }
          requestAnimationFrame(checkVolume);
        };
        requestAnimationFrame(checkVolume);
      }

      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };

      mediaRecorder.onstop = async () => {
        stopAudioMonitoring();
        if (chunksRef.current.length === 0) return;
        const elapsedSec = recordingStartTimeRef.current
          ? (Date.now() - recordingStartTimeRef.current) / 1000
          : 2;
        const blob = new Blob(chunksRef.current, { type: "audio/webm" });
        if (isAutoMode && !hasSpoken && !handsFreeRef.current) return;
        await sendAudioToBackend(blob, elapsedSec);
      };

      mediaRecorder.start();
      setIsRecording(true);
    } catch (err) {
      setHandsFree(false);
      alert("Erro ao acessar o microfone: " + err.message);
    }
  };

  const stopRecording = (cancel = false) => {
    if (cancel) chunksRef.current = [];
    if (
      mediaRecorderRef.current &&
      mediaRecorderRef.current.state === "recording"
    ) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
    }
    stopAudioMonitoring();
    setStatusText("");
  };

  const saveToReview = (
    spokenText,
    correctedSentence,
    explanationPt,
    itemLang = languageRef.current,
  ) => {
    const newItem = {
      id: Date.now(),
      date: new Date().toLocaleDateString("pt-BR"),
      language: itemLang === "it" ? "it" : "en",
      spoken: spokenText,
      corrected: correctedSentence || spokenText,
      tip: explanationPt || "Expressão salva para prática.",
    };
    setSavedMistakes((prev) => {
      if (
        prev.some(
          (m) => m.spoken === spokenText && m.corrected === newItem.corrected,
        )
      ) {
        return prev;
      }
      return [newItem, ...prev];
    });
  };

  // Integração AnkiConnect (http://127.0.0.1:8765) com detecção automática do modelo/campos (Basic ou Básico)
  const invokeAnkiConnect = async (action, params = {}) => {
    const response = await fetch(ANKI_CONNECT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, version: 6, params }),
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ao conectar com AnkiConnect`);
    }
    const data = await response.json();
    if (data.error) {
      throw new Error(data.error);
    }
    return data.result;
  };

  const resolveAnkiNoteSchema = async () => {
    const models = (await invokeAnkiConnect("modelNames")) || [];
    const chosenModel =
      models.find((m) => m === "Basic") ||
      models.find((m) => m === "Básico") ||
      models.find((m) => /basic|b[aá]sico/i.test(m) && !/digite|type|invert/i.test(m)) ||
      models[0];

    if (!chosenModel) {
      throw new Error("Nenhum tipo de nota encontrado no Anki.");
    }

    const fieldNames = (await invokeAnkiConnect("modelFieldNames", { modelName: chosenModel })) || [];
    const frontField = fieldNames[0] || "Front";
    const backField = fieldNames[1] || "Back";

    return { modelName: chosenModel, frontField, backField };
  };

  const sendToAnki = async ({
    id,
    spoken,
    corrected,
    tip,
    itemLanguage,
  }) => {
    const targetLang = (itemLanguage || languageRef.current) === "it" ? "it" : "en";
    const deckName =
      targetLang === "it" ? "Tutor AI::Italiano" : "Tutor AI::Ingles";
    const langTag = targetLang === "it" ? "🇮🇹 Italiano" : "🇺🇸 Inglês";

    const frontPhrase = (corrected || spoken || "").trim();
    if (!frontPhrase) {
      alert("Nenhuma frase válida para enviar ao Anki.");
      return;
    }

    const backLines = [`<strong>${langTag}</strong>`, `✅ ${frontPhrase}`];
    if (spoken && spoken.trim() && spoken.trim() !== frontPhrase) {
      backLines.push(`❌ Você disse: <em>${spoken.trim()}</em>`);
    }
    if (tip && tip.trim()) {
      backLines.push(`💡 ${tip.trim()}`);
    }

    setSendingAnkiId(id);
    try {
      await invokeAnkiConnect("createDeck", { deck: deckName });
      const { modelName, frontField, backField } = await resolveAnkiNoteSchema();

      await invokeAnkiConnect("addNote", {
        note: {
          deckName: deckName,
          modelName: modelName,
          fields: {
            [frontField]: frontPhrase,
            [backField]: backLines.join("<br><br>"),
          },
          options: {
            allowDuplicate: false,
          },
          tags: ["tutor-ai", targetLang === "it" ? "italiano" : "ingles"],
        },
      });

      setSentAnkiIds((prev) => ({ ...prev, [id]: true }));
    } catch (error) {
      const msg = String(error?.message || error);
      if (msg.includes("duplicate")) {
        setSentAnkiIds((prev) => ({ ...prev, [id]: true }));
        alert(`Esta frase já está cadastrada no baralho "${deckName}" do Anki.`);
      } else if (
        msg.includes("Failed to fetch") ||
        msg.includes("NetworkError")
      ) {
        alert(
          "Não foi possível conectar ao Anki Desktop (127.0.0.1:8765).\n\nVerifique se:\n1. O Anki Desktop está aberto.\n2. O plugin AnkiConnect (2055492159) está instalado com http://localhost:5173 no webCorsOriginList.",
        );
      } else {
        alert(`Erro ao enviar para o Anki: ${msg}`);
      }
    } finally {
      setSendingAnkiId(null);
    }
  };

  const exportMistakesToCSV = () => {
    if (savedMistakes.length === 0) return;

    const escapeCSV = (val) =>
      `"${String(val || "").replace(/"/g, '""').replace(/\r?\n/g, " ")}"`;

    const header = ["Idioma", "Frente (Forma Natural)", "Voce Disse", "Explicacao", "Data"];
    const rows = savedMistakes.map((item) => [
      item.language === "it" ? "Italiano" : "Ingles",
      item.corrected || item.spoken,
      item.spoken,
      item.tip,
      item.date,
    ]);

    const csvContent =
      "\uFEFF" +
      [header.map(escapeCSV).join(";"), ...rows.map((r) => r.map(escapeCSV).join(";"))].join(
        "\n",
      );

    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `tutor_ai_revisao_${getTodayKey()}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const sendAudioToBackend = async (audioBlob, durationSec = 2) => {
    cancelActiveResponse();
    setIsLoading(true);
    const currentLang = languageRef.current;
    const currentVoice = voiceRef.current;
    const currentScenario = scenarioRef.current;
    const currentLevel = levelRef.current;

    const formData = new FormData();
    formData.append("audio", audioBlob, "speech.webm");
    formData.append("scenario", currentScenario);
    formData.append("level", currentLevel);
    formData.append("voice", currentVoice);
    formData.append("language", currentLang);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const response = await fetch("http://127.0.0.1:8000/api/chat-audio", {
        method: "POST",
        body: formData,
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const data = await response.json();
      if (controller.signal.aborted) return;

      if (data.error) {
        if (!handsFreeRef.current) alert(data.error);
        setIsLoading(false);
        if (handsFreeRef.current) startRecording(true);
        return;
      }

      const hasCorrection = Boolean(data.corrected_sentence);
      updatePracticeStats(data.user_text, durationSec, hasCorrection);

      const userMsgId = Date.now();
      const aiMsgId = userMsgId + 1;

      setMessages((prev) => [
        ...prev,
        {
          id: userMsgId,
          sender: "user",
          language: currentLang,
          text: data.user_text,
          corrected: data.corrected_sentence,
          explanation: data.explanation_pt,
        },
        {
          id: aiMsgId,
          sender: "ai",
          language: currentLang,
          userSpoken: data.user_text,
          text: data.reply,
          translation: data.reply_pt,
          corrected: data.corrected_sentence,
          explanation: data.explanation_pt,
          audio: data.audio_base64,
        },
      ]);

      if (hasCorrection) {
        saveToReview(
          data.user_text,
          data.corrected_sentence,
          data.explanation_pt,
          currentLang,
        );
      }

      setIsLoading(false);
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      playAudio(data.audio_base64, 1.0, () => {
        if (handsFreeRef.current) {
          startRecording(true);
        }
      });
    } catch (error) {
      if (
        controller.signal.aborted ||
        abortControllerRef.current !== controller ||
        error?.name === "AbortError"
      ) {
        if (
          abortControllerRef.current === controller ||
          !abortControllerRef.current
        ) {
          setIsLoading(false);
        }
        return;
      }
      console.error("Erro na comunicação:", error);
      setIsLoading(false);
      setHandsFree(false);
      alert("Falha ao conectar com o servidor local: " + error.message);
    }
  };

  const playAudio = (base64, rate = 1.0, onEndedCallback = null) => {
    if (!base64) return;
    const audio = new Audio(`data:audio/mp3;base64,${base64}`);
    currentAudioRef.current = audio;
    audio.playbackRate = rate;
    audio.onpause = () => {
      if (currentAudioRef.current === audio) currentAudioRef.current = null;
    };
    audio.onended = () => {
      if (currentAudioRef.current === audio) currentAudioRef.current = null;
      if (onEndedCallback) onEndedCallback();
    };
    audio.play();
  };

  const speakBrowserTTS = (text, rate = 0.9, itemLang = languageRef.current) => {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang =
      itemLang === "it"
        ? "it-IT"
        : voiceRef.current.startsWith("en-GB")
          ? "en-GB"
          : "en-US";
    utterance.rate = rate;
    window.speechSynthesis.speak(utterance);
  };

  const toggleTranslate = (id) => {
    setTranslatedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const toggleExplanation = (id) => {
    setExpandedExplanations((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const resetConversation = async (
    newScenario = scenarioRef.current,
    newLevel = levelRef.current,
    newLanguage = languageRef.current,
  ) => {
    const formData = new FormData();
    formData.append("scenario", newScenario);
    formData.append("level", newLevel);
    formData.append("language", newLanguage);
    try {
      await fetch("http://127.0.0.1:8000/api/reset", {
        method: "POST",
        body: formData,
      });
    } catch (error) {
      console.error("Erro ao reiniciar conversa:", error);
    }
    setMessages([]);
    setTranslatedIds({});
    setExpandedExplanations({});
  };

  const handleScenarioChange = (e) => {
    const val = e.target.value;
    scenarioRef.current = val;
    setScenario(val);
    resetConversation(val, levelRef.current, languageRef.current);
  };

  const handleLevelChange = (e) => {
    const val = e.target.value;
    levelRef.current = val;
    setLevel(val);
    resetConversation(scenarioRef.current, val, languageRef.current);
  };

  const handleLanguageChange = (e) => {
    const val = e.target.value === "it" ? "it" : "en";
    languageRef.current = val;
    setLanguage(val);
    const voices = VOICES_BY_LANGUAGE[val] ?? [];
    if (voices.length > 0) {
      voiceRef.current = voices[0];
      setVoice(voices[0]);
    }
    e.target.blur(); // Evita que a próxima Barra de Espaço reabra o seletor
    resetConversation(scenarioRef.current, levelRef.current, val);
  };

  const handleVoiceChange = (e) => {
    const val = e.target.value;
    voiceRef.current = val;
    setVoice(val);
    e.target.blur();
  };

  const deleteMistake = (id) => {
    setSavedMistakes((prev) => prev.filter((item) => item.id !== id));
  };

  const formatDuration = (sec) => {
    if (sec < 60) return `${sec}s`;
    const mins = Math.floor(sec / 60);
    const remSec = sec % 60;
    return `${mins}m ${remSec}s`;
  };

  const getLast7Days = () => {
    const days = [];
    const dayNames = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
        d.getDate(),
      ).padStart(2, "0")}`;
      const entry = stats.daily?.[key] || { words: 0, seconds: 0 };
      days.push({
        key,
        label: i === 0 ? "Hoje" : dayNames[d.getDay()],
        words: entry.words,
        seconds: entry.seconds,
        isToday: i === 0,
      });
    }
    return days;
  };

  const accuracyRate =
    stats.totalTurns > 0
      ? Math.round((stats.perfectTurns / stats.totalTurns) * 100)
      : 100;

  return (
    <div style={styles.container}>
      {/* Cabeçalho estilo Gliglish */}
      <header style={styles.header}>
        <div style={styles.headerTop}>
          <div style={styles.brand}>
            <span style={styles.brandBadge}>🎙️</span>
            <h1 style={styles.title}>Tutor AI Bilingue</h1>
          </div>

          <div style={styles.navTabs}>
            <button
              onClick={() => setActiveTab("chat")}
              style={{
                ...styles.tabBtn,
                backgroundColor:
                  activeTab === "chat" ? "#ffffff" : "rgba(255,255,255,0.16)",
                color: activeTab === "chat" ? "#4f46e5" : "#ffffff",
              }}
            >
              <MessageSquare size={15} /> Conversa
            </button>
            <button
              onClick={() => setActiveTab("review")}
              style={{
                ...styles.tabBtn,
                backgroundColor:
                  activeTab === "review" ? "#ffffff" : "rgba(255,255,255,0.16)",
                color: activeTab === "review" ? "#4f46e5" : "#ffffff",
              }}
            >
              <BookOpen size={15} /> Revisão ({savedMistakes.length})
            </button>
            <button
              onClick={() => setActiveTab("stats")}
              style={{
                ...styles.tabBtn,
                backgroundColor:
                  activeTab === "stats" ? "#ffffff" : "rgba(255,255,255,0.16)",
                color: activeTab === "stats" ? "#4f46e5" : "#ffffff",
              }}
            >
              <BarChart3 size={15} /> Estatísticas
            </button>
            <button
              onClick={() => resetConversation()}
              style={styles.resetBtn}
              title="Reiniciar conversa"
            >
              <RotateCcw size={15} />
            </button>
          </div>
        </div>

        <div style={styles.selectors}>
          <select
            autoComplete="off"
            value={scenario}
            onChange={handleScenarioChange}
            style={styles.select}
          >
            <option value="free">💬 Conversa Livre</option>
            <option value="interview">💼 Entrevista (Tech)</option>
            <option value="travel">✈️ Viagem / Hotel</option>
            <option value="restaurant">🍔 Restaurante</option>
            <option value="coffee">☕ Cafeteria</option>
            <option value="doctor">🩺 Consulta Médica</option>
            <option value="meeting">💻 Reunião / Daily Tech</option>
            <option value="immigration">🛂 Imigração no Aeroporto</option>
          </select>

          <select
            autoComplete="off"
            value={level}
            onChange={handleLevelChange}
            style={styles.select}
          >
            <option value="beginner">🟢 Iniciante</option>
            <option value="intermediate">🟡 Intermediário</option>
            <option value="advanced">🔴 Avançado</option>
          </select>

          <select
            autoComplete="off"
            value={language}
            onChange={handleLanguageChange}
            style={styles.select}
            title="Idioma da conversa"
          >
            <option value="en">🇺🇸 Inglês</option>
            <option value="it">🇮🇹 Italiano</option>
          </select>

          <select
            autoComplete="off"
            value={voice}
            onChange={handleVoiceChange}
            style={styles.select}
          >
            {(VOICES_BY_LANGUAGE[language] ?? []).map((v) => (
              <option key={v} value={v}>
                {v === "en-US-JennyNeural" && "🇺🇸 Jenny (EUA - Fem)"}
                {v === "en-US-GuyNeural" && "🇺🇸 Guy (EUA - Masc)"}
                {v === "it-IT-ElsaNeural" && "🇮🇹 Elsa (Itália - Fem)"}
                {v === "it-IT-DiegoNeural" && "🇮🇹 Diego (Itália - Masc)"}
              </option>
            ))}
          </select>
        </div>
      </header>

      {activeTab === "chat" && (
        <>
          <div style={styles.chatBox}>
            {messages.length === 0 && (
              <div style={styles.emptyCard}>
                <Sparkles size={28} color="#4f46e5" />
                <p
                  style={{
                    margin: "8px 0 4px",
                    fontWeight: "600",
                    color: "#1e293b",
                  }}
                >
                  Pronto para praticar{" "}
                  {language === "it" ? "italiano" : "inglês"}!
                </p>
                <p style={{ margin: 0, fontSize: "0.9rem", color: "#64748b" }}>
                  Fale qualquer frase em{" "}
                  {language === "it" ? "italiano" : "inglês"} (ou pressione{" "}
                  <strong>Espaço</strong>). Se houver algum erro de preposição,
                  gramática ou pronúncia, o tutor corrigirá com{" "}
                  <strong>Small correction.</strong>
                </p>
              </div>
            )}

            {messages.map((msg) =>
              msg.sender === "user" ? (
                /* Balão do Usuário (Roxo estilo Gliglish) */
                <div key={msg.id} style={styles.userWrapper}>
                  <div style={styles.userBubble}>
                    <p style={styles.userText}>{msg.text}</p>

                    <div style={styles.userActions}>
                      <button
                        onClick={() =>
                          speakBrowserTTS(msg.text, 0.95, msg.language)
                        }
                        style={styles.userActionBtn}
                        title="Ouvir o que foi transcrito"
                      >
                        <Volume2 size={14} /> Play
                      </button>

                      {msg.corrected ? (
                        <button
                          onClick={() => toggleExplanation(msg.id)}
                          style={styles.userActionBadgeWarn}
                        >
                          <CheckCircle2 size={14} /> Ver correção
                        </button>
                      ) : (
                        <span style={styles.userActionBadgeOk}>
                          <CheckCircle2 size={14} /> Perfeito!
                        </span>
                      )}

                      <button
                        onClick={() =>
                          saveToReview(
                            msg.text,
                            msg.corrected,
                            msg.explanation,
                            msg.language,
                          )
                        }
                        style={styles.userActionBtn}
                        title="Salvar frase na aba Revisão"
                      >
                        <Plus size={14} /> Save phrase
                      </button>
                    </div>

                    {expandedExplanations[msg.id] && msg.explanation && (
                      <div style={styles.inlineExplanation}>
                        💡 {msg.explanation}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                /* Balão do Tutor IA (Branco com Small Correction estilo Gliglish) */
                <div key={msg.id} style={styles.aiWrapper}>
                  <div style={styles.aiBubble}>
                    {msg.corrected && (
                      <div style={styles.smallCorrectionBlock}>
                        <span style={styles.smallCorrectionLabel}>
                          Small correction:
                        </span>{" "}
                        <span style={styles.smallCorrectionSentence}>
                          {msg.corrected}
                        </span>
                        {msg.explanation && (
                          <p style={styles.smallCorrectionNote}>
                            💡 {msg.explanation}
                          </p>
                        )}
                        <div style={{ marginTop: "8px" }}>
                          <button
                            onClick={() =>
                              sendToAnki({
                                id: `chat_${msg.id}`,
                                spoken: msg.userSpoken,
                                corrected: msg.corrected,
                                tip: msg.explanation,
                                itemLanguage: msg.language,
                              })
                            }
                            disabled={sendingAnkiId === `chat_${msg.id}`}
                            style={{
                              ...styles.ankiBtn,
                              backgroundColor: sentAnkiIds[`chat_${msg.id}`]
                                ? "#dcfce7"
                                : "#eef2ff",
                              color: sentAnkiIds[`chat_${msg.id}`]
                                ? "#15803d"
                                : "#4f46e5",
                            }}
                          >
                            <Send size={13} />{" "}
                            {sendingAnkiId === `chat_${msg.id}`
                              ? "Enviando..."
                              : sentAnkiIds[`chat_${msg.id}`]
                                ? "Enviado ao Anki ✓"
                                : "Enviar p/ Anki"}
                          </button>
                        </div>
                      </div>
                    )}

                    <p style={styles.aiText}>{msg.text}</p>

                    {translatedIds[msg.id] && msg.translation && (
                      <p style={styles.translationText}>🇧🇷 {msg.translation}</p>
                    )}

                    <div style={styles.aiActions}>
                      <button
                        onClick={() => playAudio(msg.audio, 1.0)}
                        style={styles.aiActionBtn}
                      >
                        <Volume2 size={15} /> Play
                      </button>

                      <button
                        onClick={() => playAudio(msg.audio, 0.7)}
                        style={styles.aiActionBtn}
                        title="Ouvir devagar (0.7x)"
                      >
                        <Snail size={15} /> 0.7x
                      </button>

                      {msg.translation && (
                        <button
                          onClick={() => toggleTranslate(msg.id)}
                          style={{
                            ...styles.aiActionBtn,
                            color: translatedIds[msg.id]
                              ? "#4f46e5"
                              : "#475569",
                            fontWeight: translatedIds[msg.id] ? "700" : "500",
                          }}
                        >
                          <Languages size={15} /> Translate
                        </button>
                      )}

                      {msg.corrected && (
                        <button
                          onClick={() =>
                            saveToReview(
                              msg.corrected,
                              msg.corrected,
                              msg.explanation,
                              msg.language,
                            )
                          }
                          style={styles.aiActionBtn}
                        >
                          <Plus size={15} /> Save words...
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ),
            )}

            {isLoading && (
              <p style={styles.loading}>
                Analisando sua frase e preparando resposta...
              </p>
            )}
            {statusText && !isLoading && (
              <p style={styles.statusText}>{statusText}</p>
            )}
          </div>

          <div style={styles.controls}>
            <button
              onClick={() => setHandsFree(!handsFree)}
              style={{
                ...styles.handsFreeBtn,
                backgroundColor: handsFree ? "#4f46e5" : "#f1f5f9",
                color: handsFree ? "#ffffff" : "#334155",
                borderColor: handsFree ? "#4f46e5" : "#cbd5e1",
              }}
              title="Detecta automaticamente quando você fala e faz silêncio"
            >
              <Radio size={18} />{" "}
              {handsFree ? "Hands-Free: ON" : "Hands-Free: OFF"}
            </button>

            {!handsFree && (
              <>
                {!isRecording ? (
                  <button
                    onClick={() => startRecording(false)}
                    disabled={isLoading}
                    style={styles.recordBtn}
                  >
                    <Mic size={22} /> Falar (Espaço)
                  </button>
                ) : (
                  <button
                    onClick={() => stopRecording(false)}
                    style={styles.stopBtn}
                  >
                    <Square size={22} /> Enviar Resposta (Espaço)
                  </button>
                )}
              </>
            )}
          </div>
        </>
      )}

      {activeTab === "review" && (
        <div style={styles.chatBox}>
          <div style={styles.sectionHeader}>
            <h2 style={styles.sectionTitle}>Frases e Correções Salvas</h2>
            {savedMistakes.length > 0 && (
              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                <button
                  onClick={exportMistakesToCSV}
                  style={styles.exportCsvBtn}
                  title="Baixar planilha CSV compatível com Excel e Anki"
                >
                  <Download size={14} /> Exportar CSV
                </button>
                <button
                  onClick={() => setSavedMistakes([])}
                  style={styles.clearAllBtn}
                >
                  Limpar Tudo
                </button>
              </div>
            )}
          </div>

          {savedMistakes.length === 0 ? (
            <div style={styles.emptyCard}>
              <p style={{ margin: 0, color: "#64748b" }}>
                Nenhuma correção registrada ainda. Continue conversando para
                salvar frases automaticamente aqui!
              </p>
            </div>
          ) : (
            savedMistakes.map((item) => (
              <div key={item.id} style={styles.whiteCard}>
                <div style={styles.reviewCardTop}>
                  <span style={styles.reviewDate}>
                    {item.language === "it" ? "🇮🇹 Italiano" : "🇺🇸 Inglês"} •{" "}
                    {item.date}
                  </span>
                  <div
                    style={{
                      display: "flex",
                      gap: "8px",
                      alignItems: "center",
                      flexWrap: "wrap",
                    }}
                  >
                    <button
                      onClick={() =>
                        sendToAnki({
                          id: item.id,
                          spoken: item.spoken,
                          corrected: item.corrected,
                          tip: item.tip,
                          itemLanguage: item.language,
                        })
                      }
                      disabled={sendingAnkiId === item.id}
                      style={{
                        ...styles.ankiBtn,
                        backgroundColor: sentAnkiIds[item.id]
                          ? "#dcfce7"
                          : "#eef2ff",
                        color: sentAnkiIds[item.id] ? "#15803d" : "#4f46e5",
                      }}
                      title="Enviar card diretamente para o Anki Desktop"
                    >
                      <Send size={13} />{" "}
                      {sendingAnkiId === item.id
                        ? "Enviando..."
                        : sentAnkiIds[item.id]
                          ? "Enviado ao Anki ✓"
                          : "Enviar p/ Anki"}
                    </button>
                    <button
                      onClick={() =>
                        speakBrowserTTS(
                          item.corrected || item.spoken,
                          0.85,
                          item.language,
                        )
                      }
                      style={styles.aiActionBtn}
                      title="Ouvir forma correta"
                    >
                      <Volume2 size={14} /> Ouvir Correto
                    </button>
                    <button
                      onClick={() => deleteMistake(item.id)}
                      style={styles.deleteBtn}
                      title="Remover item"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
                {item.spoken !== item.corrected && (
                  <p
                    style={{
                      margin: "6px 0 2px",
                      color: "#ef4444",
                      fontSize: "0.9rem",
                    }}
                  >
                    ❌ Você disse: "{item.spoken}"
                  </p>
                )}
                <p
                  style={{
                    margin: "4px 0",
                    color: "#15803d",
                    fontWeight: "600",
                  }}
                >
                  ✅ Forma natural: "{item.corrected || item.spoken}"
                </p>
                <p
                  style={{
                    margin: "6px 0 0",
                    color: "#475569",
                    fontSize: "0.9rem",
                  }}
                >
                  💡 {item.tip}
                </p>
              </div>
            ))
          )}
        </div>
      )}

      {activeTab === "stats" && (
        <div style={styles.chatBox}>
          <div style={styles.sectionHeader}>
            <h2 style={styles.sectionTitle}>Seu Progresso de Fala</h2>
            {stats.totalTurns > 0 && (
              <button
                onClick={() =>
                  setStats({
                    totalWords: 0,
                    totalSeconds: 0,
                    totalTurns: 0,
                    perfectTurns: 0,
                    daily: {},
                  })
                }
                style={styles.clearAllBtn}
              >
                Zerar Estatísticas
              </button>
            )}
          </div>

          <div style={styles.statsGrid}>
            <div style={styles.statCard}>
              <span style={styles.statLabel}>Palavras Praticadas</span>
              <strong style={styles.statValue}>{stats.totalWords}</strong>
              <span style={styles.statSub}>
                {stats.totalTurns} frases faladas
              </span>
            </div>

            <div style={styles.statCard}>
              <span style={styles.statLabel}>Tempo de Fala</span>
              <strong style={styles.statValue}>
                {formatDuration(stats.totalSeconds)}
              </strong>
              <span style={styles.statSub}>Tempo ativo no microfone</span>
            </div>

            <div style={styles.statCard}>
              <span style={styles.statLabel}>Frases Perfeitas</span>
              <strong style={{ ...styles.statValue, color: "#16a34a" }}>
                {accuracyRate}%
              </strong>
              <span style={styles.statSub}>
                {stats.perfectTurns} de {stats.totalTurns} sem correção
              </span>
            </div>
          </div>

          <div style={styles.whiteCard}>
            <h3
              style={{
                margin: "0 0 16px 0",
                fontSize: "1rem",
                color: "#1e293b",
              }}
            >
              Evolução Semanal (Últimos 7 dias)
            </h3>
            {(() => {
              const days = getLast7Days();
              const maxWords = Math.max(...days.map((d) => d.words), 20);
              return (
                <div style={styles.chartContainer}>
                  {days.map((day) => {
                    const heightPct = Math.round((day.words / maxWords) * 100);
                    return (
                      <div key={day.key} style={styles.barColumn}>
                        <span style={styles.barValue}>
                          {day.words > 0 ? day.words : ""}
                        </span>
                        <div style={styles.barTrack}>
                          <div
                            style={{
                              ...styles.barFill,
                              height: `${Math.max(heightPct, day.words > 0 ? 8 : 2)}%`,
                              backgroundColor: day.isToday
                                ? "#4f46e5"
                                : "#94a3b8",
                            }}
                          />
                        </div>
                        <span
                          style={{
                            ...styles.barLabel,
                            color: day.isToday ? "#4f46e5" : "#64748b",
                            fontWeight: day.isToday ? "700" : "500",
                          }}
                        >
                          {day.label}
                        </span>
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </div>
        </div>
      )}
    </div>
  );
}

const styles = {
  container: {
    maxWidth: "820px",
    margin: "0 auto",
    height: "100vh",
    display: "flex",
    flexDirection: "column",
    backgroundColor: "#eef2ff",
    backgroundImage: "radial-gradient(#c7d2fe 1.2px, transparent 1.2px)",
    backgroundSize: "20px 20px",
    color: "#1e293b",
    fontFamily: "system-ui, -apple-system, sans-serif",
  },
  header: {
    padding: "14px 20px",
    background: "linear-gradient(135deg, #4f46e5 0%, #6366f1 100%)",
    color: "#ffffff",
    boxShadow: "0 2px 10px rgba(79, 70, 229, 0.2)",
    display: "flex",
    flexDirection: "column",
    gap: "12px",
  },
  headerTop: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    flexWrap: "wrap",
    gap: "8px",
  },
  brand: { display: "flex", alignItems: "center", gap: "8px" },
  brandBadge: { fontSize: "1.4rem" },
  title: {
    fontSize: "1.25rem",
    margin: 0,
    fontWeight: "700",
    letterSpacing: "-0.3px",
  },
  navTabs: {
    display: "flex",
    gap: "6px",
    alignItems: "center",
    flexWrap: "wrap",
  },
  tabBtn: {
    display: "flex",
    alignItems: "center",
    gap: "5px",
    border: "none",
    padding: "7px 12px",
    borderRadius: "8px",
    cursor: "pointer",
    fontSize: "0.84rem",
    fontWeight: "600",
    transition: "0.15s",
  },
  selectors: { display: "flex", gap: "8px", flexWrap: "wrap" },
  select: {
    flex: 1,
    minWidth: "145px",
    backgroundColor: "rgba(255, 255, 255, 0.95)",
    color: "#1e293b",
    border: "none",
    padding: "7px 10px",
    borderRadius: "8px",
    fontSize: "0.85rem",
    fontWeight: "500",
    cursor: "pointer",
  },
  resetBtn: {
    display: "flex",
    alignItems: "center",
    background: "rgba(255,255,255,0.16)",
    color: "#ffffff",
    border: "none",
    padding: "8px 10px",
    borderRadius: "8px",
    cursor: "pointer",
  },
  chatBox: {
    flex: 1,
    padding: "20px",
    overflowY: "auto",
    display: "flex",
    flexDirection: "column",
    gap: "16px",
  },
  emptyCard: {
    backgroundColor: "#ffffff",
    borderRadius: "14px",
    padding: "24px",
    textAlign: "center",
    boxShadow: "0 2px 8px rgba(15, 23, 42, 0.05)",
    marginTop: "20px",
  },
  userWrapper: { display: "flex", justifyContent: "flex-end" },
  userBubble: {
    maxWidth: "82%",
    backgroundColor: "#4f46e5",
    color: "#ffffff",
    padding: "14px 18px",
    borderRadius: "14px",
    boxShadow: "0 3px 10px rgba(79, 70, 229, 0.2)",
  },
  userText: { margin: 0, fontSize: "1rem", lineHeight: "1.5" },
  userActions: {
    marginTop: "10px",
    paddingTop: "8px",
    borderTop: "1px solid rgba(255,255,255,0.18)",
    display: "flex",
    alignItems: "center",
    gap: "10px",
    flexWrap: "wrap",
  },
  userActionBtn: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    background: "transparent",
    border: "none",
    color: "#e0e7ff",
    padding: "2px 4px",
    cursor: "pointer",
    fontSize: "0.8rem",
    fontWeight: "500",
  },
  userActionBadgeWarn: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    background: "rgba(254, 240, 138, 0.2)",
    border: "none",
    color: "#fef08a",
    padding: "3px 8px",
    borderRadius: "6px",
    cursor: "pointer",
    fontSize: "0.78rem",
    fontWeight: "600",
  },
  userActionBadgeOk: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    color: "#bbf7d0",
    fontSize: "0.78rem",
    fontWeight: "600",
  },
  inlineExplanation: {
    marginTop: "8px",
    backgroundColor: "rgba(0,0,0,0.2)",
    padding: "8px 10px",
    borderRadius: "8px",
    fontSize: "0.85rem",
    color: "#fef9c3",
  },
  aiWrapper: { display: "flex", justifyContent: "flex-start" },
  aiBubble: {
    maxWidth: "85%",
    backgroundColor: "#ffffff",
    color: "#1e293b",
    padding: "16px 18px",
    borderRadius: "14px",
    boxShadow: "0 2px 10px rgba(15, 23, 42, 0.06)",
    border: "1px solid #e2e8f0",
  },
  smallCorrectionBlock: {
    marginBottom: "12px",
    paddingBottom: "10px",
    borderBottom: "1px dashed #cbd5e1",
    fontSize: "0.95rem",
    lineHeight: "1.45",
  },
  smallCorrectionLabel: {
    color: "#4f46e5",
    fontWeight: "700",
  },
  smallCorrectionSentence: {
    color: "#0f172a",
    fontWeight: "600",
  },
  smallCorrectionNote: {
    margin: "4px 0 0 0",
    fontSize: "0.84rem",
    color: "#64748b",
  },
  ankiBtn: {
    display: "inline-flex",
    alignItems: "center",
    gap: "5px",
    border: "1px solid #c7d2fe",
    padding: "4px 10px",
    borderRadius: "6px",
    cursor: "pointer",
    fontSize: "0.78rem",
    fontWeight: "600",
    transition: "0.15s",
  },
  exportCsvBtn: {
    display: "inline-flex",
    alignItems: "center",
    gap: "5px",
    background: "#e0e7ff",
    color: "#3730a3",
    border: "none",
    padding: "6px 12px",
    borderRadius: "8px",
    cursor: "pointer",
    fontSize: "0.8rem",
    fontWeight: "600",
  },
  aiText: { margin: 0, fontSize: "1rem", lineHeight: "1.55", color: "#1e293b" },
  translationText: {
    margin: "8px 0 0 0",
    padding: "6px 10px",
    backgroundColor: "#f8fafc",
    borderRadius: "6px",
    fontSize: "0.88rem",
    color: "#475569",
    fontStyle: "italic",
  },
  aiActions: {
    marginTop: "12px",
    paddingTop: "8px",
    borderTop: "1px solid #f1f5f9",
    display: "flex",
    alignItems: "center",
    gap: "12px",
    flexWrap: "wrap",
  },
  aiActionBtn: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    background: "transparent",
    border: "none",
    color: "#475569",
    padding: "3px 6px",
    borderRadius: "6px",
    cursor: "pointer",
    fontSize: "0.82rem",
    fontWeight: "500",
  },
  loading: { color: "#4f46e5", textAlign: "center", fontWeight: "500" },
  statusText: { color: "#6d28d9", textAlign: "center", fontWeight: "600" },
  controls: {
    padding: "14px 20px",
    backgroundColor: "#ffffff",
    borderTop: "1px solid #e2e8f0",
    display: "flex",
    justifyContent: "center",
    alignItems: "center",
    gap: "12px",
    flexWrap: "wrap",
  },
  handsFreeBtn: {
    display: "flex",
    alignItems: "center",
    gap: "7px",
    border: "1px solid",
    padding: "11px 16px",
    borderRadius: "999px",
    fontSize: "0.88rem",
    fontWeight: "600",
    cursor: "pointer",
  },
  recordBtn: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    backgroundColor: "#4f46e5",
    color: "#ffffff",
    border: "none",
    padding: "12px 26px",
    borderRadius: "999px",
    fontSize: "0.98rem",
    fontWeight: "700",
    cursor: "pointer",
    boxShadow: "0 4px 12px rgba(79, 70, 229, 0.3)",
  },
  stopBtn: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    backgroundColor: "#ef4444",
    color: "#ffffff",
    border: "none",
    padding: "12px 26px",
    borderRadius: "999px",
    fontSize: "0.98rem",
    fontWeight: "700",
    cursor: "pointer",
  },
  sectionHeader: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    gap: "8px",
    flexWrap: "wrap",
  },
  sectionTitle: { margin: 0, fontSize: "1.1rem", color: "#1e293b" },
  clearAllBtn: {
    background: "#fee2e2",
    color: "#b91c1c",
    border: "none",
    padding: "6px 12px",
    borderRadius: "8px",
    cursor: "pointer",
    fontSize: "0.8rem",
    fontWeight: "600",
  },
  whiteCard: {
    backgroundColor: "#ffffff",
    border: "1px solid #e2e8f0",
    borderRadius: "12px",
    padding: "16px",
    boxShadow: "0 2px 6px rgba(15, 23, 42, 0.04)",
  },
  reviewCardTop: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    gap: "8px",
    flexWrap: "wrap",
  },
  reviewDate: { fontSize: "0.75rem", color: "#64748b", fontWeight: "600" },
  deleteBtn: {
    background: "#fee2e2",
    color: "#dc2626",
    border: "none",
    padding: "4px 8px",
    borderRadius: "6px",
    cursor: "pointer",
  },
  statsGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
    gap: "12px",
  },
  statCard: {
    backgroundColor: "#ffffff",
    border: "1px solid #e2e8f0",
    borderRadius: "12px",
    padding: "16px",
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    boxShadow: "0 2px 6px rgba(15, 23, 42, 0.04)",
  },
  statLabel: { fontSize: "0.82rem", color: "#64748b" },
  statValue: { fontSize: "1.65rem", color: "#4f46e5", fontWeight: "800" },
  statSub: { fontSize: "0.78rem", color: "#94a3b8" },
  chartContainer: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "flex-end",
    height: "160px",
    gap: "10px",
    paddingTop: "10px",
  },
  barColumn: {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    height: "100%",
    gap: "6px",
  },
  barValue: { fontSize: "0.75rem", color: "#475569", height: "16px" },
  barTrack: {
    flex: 1,
    width: "100%",
    maxWidth: "36px",
    backgroundColor: "#f1f5f9",
    borderRadius: "8px",
    display: "flex",
    alignItems: "flex-end",
    overflow: "hidden",
  },
  barFill: {
    width: "100%",
    borderRadius: "8px",
    transition: "height 0.3s ease",
  },
  barLabel: { fontSize: "0.78rem" },
};
