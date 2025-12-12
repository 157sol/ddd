const express = require("express");
const http = require("http");
const path = require("path");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// 정적 파일 서빙 (public/index.html 등)
app.use(express.static(path.join(__dirname, "public")));

const PORT = process.env.PORT || 3000;

// 단어 풀 (필요하면 더 추가해도 됨)
const WORD_POOL = [
  "고양이","강아지","버스","라면","학교","친구","치킨","피자",
  "비","꿈","게임","공포","시험","사랑","밤","별","노을","휴대폰",
  "카페","감자","떡볶이","소나기","노래","사진","바다","놀이공원"
];

// 방 상태 저장
// room = {
//   id, name, type, password, hostId,
//   settings: { wordCount, timeLimit, rounds, maxPlayers, chatEnabled },
//   players: {
//     socketId: { id, nickname, role: "player"|"spectator", words:[], sentence:"", score:0 }
//   },
//   phase: "waiting"|"writing"|"reveal"|"finished",
//   currentRound,
//   timeLeft,
//   timerId,
//   votes: { "voterId:targetId": 점수 }
// }
const rooms = new Map();
let nextRoomId = 1;

function createRoomId() {
  return String(nextRoomId++);
}

function getRoomListForLobby() {
  const list = [];
  for (const room of rooms.values()) {
    const playerCount = Object.values(room.players).filter(
      (p) => p.role === "player"
    ).length;
    let status = "대기중";
    if (room.phase === "writing") status = "라운드 진행중";
    else if (room.phase === "reveal") status = "투표/결과";
    else if (room.phase === "finished") status = "게임 종료";

    list.push({
      id: room.id,
      name: room.name,
      type: room.type, // public / secret
      status,
      players: playerCount,
      maxPlayers: room.settings.maxPlayers || 8
    });
  }
  return list;
}

function publicRoomState(room) {
  return {
    id: room.id,
    name: room.name,
    type: room.type,
    hostId: room.hostId,
    phase: room.phase,
    currentRound: room.currentRound,
    totalRounds: room.settings.rounds,
    timeLimit: room.settings.timeLimit,
    wordCount: room.settings.wordCount,
    chatEnabled: room.settings.chatEnabled,
    players: Object.values(room.players).map((p) => ({
      id: p.id,
      nickname: p.nickname,
      role: p.role,
      score: p.score,
      hasSubmitted: !!p.sentence
    }))
  };
}

function broadcastLobby() {
  io.emit("lobbyUpdate", getRoomListForLobby());
}

function sendRoomState(room) {
  io.to(room.id).emit("roomState", publicRoomState(room));
}

function clearRoomTimer(room) {
  if (room.timerId) {
    clearInterval(room.timerId);
    room.timerId = null;
  }
}

function assignWordsForRound(room) {
  const used = new Set();
  const players = Object.values(room.players).filter(
    (p) => p.role === "player"
  );

  players.forEach((p) => {
    p.words = [];
    p.sentence = "";
  });

  players.forEach((p) => {
    for (let i = 0; i < room.settings.wordCount; i++) {
      let word = null;
      let tries = 0;
      while (!word && tries < 50) {
        const candidate =
          WORD_POOL[Math.floor(Math.random() * WORD_POOL.length)];
        if (!used.has(candidate)) {
          word = candidate;
          used.add(candidate);
        }
        tries++;
      }
      if (!word) {
        // 만약 단어 풀 부족하면 그냥 중복 허용
        word =
          WORD_POOL[Math.floor(Math.random() * WORD_POOL.length)];
      }
      p.words.push(word);
    }
  });

  // 각 플레이어에게만 자신의 단어 전송
  players.forEach((p) => {
    io.to(p.id).emit("yourWords", { words: p.words });
  });
}

function startRound(room, settingsFromHost) {
  clearRoomTimer(room);

  // 설정 적용 (호스트가 보낸 값)
  room.settings.wordCount = Number(settingsFromHost.wordCount || 3);
  room.settings.timeLimit = Number(settingsFromHost.timeLimit || 60);
  room.settings.rounds = Number(settingsFromHost.rounds || 3);
  room.settings.chatEnabled = !!settingsFromHost.chatEnabled;

  if (!room.settings.maxPlayers) {
    room.settings.maxPlayers = 8;
  }

  if (room.currentRound >= room.settings.rounds) {
    room.phase = "finished";
    sendRoomState(room);
    return;
  }

  room.currentRound += 1;
  room.votes = {}; // ★ 라운드 시작할 때 투표 기록 초기화
  room.phase = "writing";
  room.timeLeft = room.settings.timeLimit;

  assignWordsForRound(room);

  io.to(room.id).emit("roundStarted", {
    round: room.currentRound,
    totalRounds: room.settings.rounds
  });

  // 타이머
  io.to(room.id).emit("timerUpdate", { timeLeft: room.timeLeft });
  room.timerId = setInterval(() => {
    room.timeLeft -= 1;
    if (room.timeLeft <= 0) {
      room.timeLeft = 0;
      io.to(room.id).emit("timerUpdate", { timeLeft: room.timeLeft });
      endRound(room, true);
    } else {
      io.to(room.id).emit("timerUpdate", { timeLeft: room.timeLeft });
    }
  }, 1000);

  sendRoomState(room);
}

function endRound(room, fromTimeout = false) {
  clearRoomTimer(room);
  if (room.phase !== "writing") return;

  room.phase = "reveal";

  const players = Object.values(room.players).filter(
    (p) => p.role === "player"
  );

  players.forEach((p) => {
    if (!p.sentence || !p.sentence.trim()) {
      p.sentence = "(시간 안에 제출하지 못했어요🥲)";
    }
  });

  const revealPayload = {
    round: room.currentRound,
    players: players.map((p) => ({
      id: p.id,
      nickname: p.nickname,
      words: p.words,
      sentence: p.sentence,
      score: p.score
    })),
    fromTimeout
  };

  io.to(room.id).emit("roundReveal", revealPayload);
  sendRoomState(room);
}

io.on("connection", (socket) => {
  // 접속한 사람에게 현재 로비 방 목록 보내기
  socket.emit("lobbyUpdate", getRoomListForLobby());

  // 방 만들기
  socket.on("createRoom", (data) => {
    const nickname = (data.nickname || "").trim();
    const roomName = (data.roomName || "").trim();
    const type = data.type === "secret" ? "secret" : "public";
    const password =
      type === "secret" ? (data.password || "").trim() : null;

    if (!nickname || !roomName) {
      socket.emit("roomError", {
        message: "닉네임과 방 이름은 적어야지 친구야🩷"
      });
      return;
    }

    const roomId = createRoomId();
    const room = {
      id: roomId,
      name: roomName,
      type,
      password,
      hostId: socket.id,
      settings: {
        wordCount: 3,
        timeLimit: 60,
        rounds: 3,
        maxPlayers: 8,
        chatEnabled: true
      },
      players: {},
      phase: "waiting",
      currentRound: 0,
      timeLeft: 0,
      timerId: null,
      votes: {} // ★ 투표 기록
    };

    room.players[socket.id] = {
      id: socket.id,
      nickname,
      role: "player",
      words: [],
      sentence: "",
      score: 0
    };

    rooms.set(roomId, room);
    socket.join(roomId);

    socket.emit("roomJoined", {
      roomId,
      meId: socket.id
    });
    sendRoomState(room);
    broadcastLobby();
  });

  // 방 입장하기
  socket.on("joinRoom", (data) => {
    const nickname = (data.nickname || "").trim();
    const roomId = data.roomId;
    const role = data.role === "spectator" ? "spectator" : "player";
    const password = (data.password || "").trim();

    const room = rooms.get(roomId);
    if (!room) {
      socket.emit("roomError", { message: "존재하지 않는 방이에요." });
      return;
    }
    if (!nickname) {
      socket.emit("roomError", { message: "닉네임부터 적어야지 친구야🩷" });
      return;
    }
    if (room.type === "secret" && room.password !== password) {
      socket.emit("roomError", { message: "비밀번호가 틀렸어요." });
      return;
    }

    const playerCount = Object.values(room.players).filter(
      (p) => p.role === "player"
    ).length;
    if (
      role === "player" &&
      playerCount >= (room.settings.maxPlayers || 8)
    ) {
      socket.emit("roomError", {
        message: "플레이어 인원이 가득 찼어요. 관전자로만 입장 가능!"
      });
      return;
    }

    room.players[socket.id] = {
      id: socket.id,
      nickname,
      role,
      words: [],
      sentence: "",
      score: 0
    };

    socket.join(roomId);
    socket.emit("roomJoined", { roomId, meId: socket.id });
    sendRoomState(room);
    broadcastLobby();
  });

  // 게임 시작 (호스트만)
  socket.on("startGame", (data) => {
    const roomId = data.roomId;
    const room = rooms.get(roomId);
    if (!room) return;
    if (room.hostId !== socket.id) {
      socket.emit("roomError", { message: "방장만 시작할 수 있어요!" });
      return;
    }
    if (room.phase === "finished") {
      socket.emit("roomError", {
        message: "이미 모든 라운드를 끝냈어요."
      });
      return;
    }

    startRound(room, data.settings || {});
  });

  // 문장 제출
  socket.on("submitSentence", (data) => {
    const roomId = data.roomId;
    const text = (data.text || "").trim();
    const room = rooms.get(roomId);
    if (!room) return;
    const player = room.players[socket.id];
    if (!player || player.role !== "player") return;
    if (room.phase !== "writing") return;

    // 간단 검증: 너무 짧은 문장 막기
    if (text.length < 5) {
      socket.emit("sentenceError", {
        message: "문장이 너무 짧아요. 조금만 더 써줘요!"
      });
      return;
    }

    player.sentence = text;

    // 모두 제출했는지 확인
    const players = Object.values(room.players).filter(
      (p) => p.role === "player"
    );
    const allSubmitted = players.every(
      (p) => p.sentence && p.sentence.trim().length > 0
    );
    if (allSubmitted) {
      endRound(room, false);
    } else {
      sendRoomState(room);
    }
  });

  // 투표 (1~5점, 다시 누르면 점수 덮어쓰기)
  socket.on("voteSentence", (data) => {
    const roomId = data.roomId;
    const targetId = data.targetId;
    const score = Number(data.score);

    const room = rooms.get(roomId);
    if (!room) return;
    if (room.phase !== "reveal") return;

    const voter = room.players[socket.id];
    const target = room.players[targetId];
    if (!voter || !target) return;
    if (voter.id === target.id) return;
    if (voter.role !== "player" || target.role !== "player") return;
    if (isNaN(score) || score < 1 || score > 5) return;

    if (!room.votes) {
      room.votes = {};
    }

    const key = `${voter.id}:${target.id}`;
    const prevScore = room.votes[key] || 0;

    if (prevScore) {
      target.score -= prevScore;
      if (target.score < 0) target.score = 0;
    }

    target.score += score;
    room.votes[key] = score;

    io.to(room.id).emit("scoreUpdate", {
      players: Object.values(room.players).map((p) => ({
        id: p.id,
        nickname: p.nickname,
        role: p.role,
        score: p.score
      }))
    });
  });

  // 채팅
  socket.on("sendChat", (data) => {
    const roomId = data.roomId;
    const text = (data.text || "").trim();
    const room = rooms.get(roomId);
    if (!room) return;
    const player = room.players[socket.id];
    if (!player) return;

    if (!room.settings.chatEnabled) {
      socket.emit("systemMessage", {
        text: "방장이 채팅을 꺼두었어요."
      });
      return;
    }
    if (!text) return;

    // 자기 비밀 단어 포함 여부 체크
    const words = player.words || [];
    const forbidden = words.find((w) => w && text.includes(w));
    if (forbidden) {
      socket.emit("systemMessage", {
        text: "⚠️ 자기 비밀 단어는 라운드 끝날 때까지 채팅에 쓰면 안 돼요!"
      });
      return;
    }

    io.to(room.id).emit("chatMessage", {
      nickname: player.nickname,
      text
    });
  });

  // 채팅 허용 토글 (방장)
  socket.on("setChatEnabled", (data) => {
    const roomId = data.roomId;
    const enabled = !!data.enabled;
    const room = rooms.get(roomId);
    if (!room) return;
    if (room.hostId !== socket.id) return;

    room.settings.chatEnabled = enabled;
    sendRoomState(room);
  });

  // 플레이어 강퇴 (방장만)
  socket.on("kickPlayer", (data) => {
    const roomId = data.roomId;
    const targetId = data.targetId;
    const room = rooms.get(roomId);
    if (!room) return;
    if (room.hostId !== socket.id) return;

    const target = room.players[targetId];
    if (!target) return;

    // 강퇴 대상 소켓을 방에서 내보내기
    const targetSocket = io.sockets.sockets.get(targetId);
    if (targetSocket) {
      targetSocket.leave(roomId);
      targetSocket.emit("roomError", {
        message: "방장에 의해 강퇴되었어요. 다른 방에 다시 들어가 볼까요?🥲",
      });
    }

    delete room.players[targetId];

    const remaining = Object.values(room.players);
    if (remaining.length === 0) {
      clearRoomTimer(room);
      rooms.delete(room.id);
      broadcastLobby();
      return;
    }

    // 방장을 강퇴한 경우, 새 방장 지정
    if (!room.players[room.hostId]) {
      const newHost = remaining.find((p) => p.role === "player") || remaining[0];
      room.hostId = newHost.id;
    }

    sendRoomState(room);
    broadcastLobby();
  });

  // 방 나가기 (선택적)
  socket.on("leaveRoom", (roomId) => {
    const room = rooms.get(roomId);
    if (!room) return;

    if (room.players[socket.id]) {
      delete room.players[socket.id];
      socket.leave(roomId);
    }

    const remaining = Object.values(room.players);
    if (remaining.length === 0) {
      clearRoomTimer(room);
      rooms.delete(roomId);
      broadcastLobby();
      return;
    }

    // 방장 나갔으면 방장 교체
    if (!room.players[room.hostId]) {
      const newHost = remaining.find((p) => p.role === "player") || remaining[0];
      room.hostId = newHost.id;
    }

    sendRoomState(room);
    broadcastLobby();
  });

  socket.on("disconnect", () => {
    // 모든 방에서 이 소켓 제거
    for (const room of rooms.values()) {
      if (room.players[socket.id]) {
        delete room.players[socket.id];
        socket.leave(room.id);

        const remaining = Object.values(room.players);
        if (remaining.length === 0) {
          clearRoomTimer(room);
          rooms.delete(room.id);
          continue;
        }

        if (!room.players[room.hostId]) {
          const newHost =
            remaining.find((p) => p.role === "player") || remaining[0];
          room.hostId = newHost.id;
        }

        sendRoomState(room);
        broadcastLobby();
      }
    }
  });
});

server.listen(PORT, () => {
  console.log("Server running on port", PORT);
});
