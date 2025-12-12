// extra.js
// 별점 투표 + 한 문장씩 보여주기 + 강퇴 이벤트 처리

// 별점용 CSS 동적으로 추가
(function () {
  const css = `
    .star-vote {
      display: inline-flex;
      gap: 4px;
      align-items: center;
    }
    .star-btn {
      border: none;
      background: transparent;
      cursor: pointer;
      font-size: 1rem;
      line-height: 1;
      padding: 2px 3px;
    }
    .star-btn.on {
      transform: scale(1.05);
    }
    .reveal-nav {
      margin-top: 8px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 0.78rem;
      color: #9ca3af;
    }
    .reveal-nav .btn.small {
      font-size: 0.72rem;
      padding: 4px 8px;
    }
  `;
  const style = document.createElement("style");
  style.textContent = css;
  document.head.appendChild(style);
})();

// 기존 전역 변수랑 같이 쓰일 추가 전역
let revealPlayers = [];
let revealIndex = 0;

// 타이머: 0초 되면 자동 투표 X, 그냥 마감만
function startVoteTimer() {
  clearVoteTimer();
  const voteTimeInput = $("#settingVoteTime");
  let seconds = parseInt(voteTimeInput.value || "10", 10);
  if (isNaN(seconds) || seconds < 5) seconds = 10;
  $("#voteTimerRow").classList.remove("hidden");
  $("#voteTimerText").textContent = `${seconds}초`;
  voteTimerId = setInterval(() => {
    seconds -= 1;
    if (seconds <= 0) {
      clearVoteTimer();
      $("#voteTimerText").textContent = "마감";
      $$(".star-btn").forEach((btn) => {
        btn.disabled = true;
      });
    } else {
      $("#voteTimerText").textContent = `${seconds}초`;
    }
  }, 1000);
}

// 라운드 결과 도착했을 때: 한 문장씩 보기 모드로 전환
function renderReveal(payload) {
  lastReveal = payload;
  const players = (payload && payload.players) ? payload.players.slice() : [];
  players.forEach((p) => {
    if (typeof p.myScore !== "number") {
      p.myScore = 0;
    }
  });
  revealPlayers = players;
  revealIndex = 0;
  renderCurrentRevealItem();
  startVoteTimer();
}

// 현재 인덱스(revealIndex)에 해당하는 한 명만 화면에 렌더링
function renderCurrentRevealItem() {
  const list = $("#revealList");
  list.innerHTML = "";
  if (!revealPlayers || revealPlayers.length === 0) return;

  const p = revealPlayers[revealIndex];

  const item = document.createElement("div");
  item.className = "reveal-item";

  const header = document.createElement("div");
  header.className = "reveal-header";

  const name = document.createElement("div");
  name.className = "reveal-name";
  name.textContent = p.nickname + (p.id === myId ? " (나)" : "");
  header.appendChild(name);

  const wordsBox = document.createElement("div");
  wordsBox.className = "reveal-words";
  (p.words || []).forEach((w) => {
    const span = document.createElement("span");
    span.textContent = w;
    wordsBox.appendChild(span);
  });

  const sentence = document.createElement("div");
  sentence.className = "reveal-sentence";
  sentence.textContent = p.sentence || "";

  item.appendChild(header);
  item.appendChild(wordsBox);
  item.appendChild(sentence);

  // 자기 자신이 아니고, 플레이어일 때만 투표 가능
  if (p.id !== myId && myRole === "player") {
    const voteRow = document.createElement("div");
    voteRow.className = "vote-row";

    const label = document.createElement("span");
    label.textContent = "점수:";

    const starsWrap = document.createElement("div");
    starsWrap.className = "star-vote";
    starsWrap.dataset.playerId = p.id;
    starsWrap.dataset.selected = String(p.myScore || 0);

    const starButtons = [];

    function updateStars(score) {
      starsWrap.dataset.selected = String(score || 0);
      starButtons.forEach((btn, idx) => {
        if (idx < score) {
          btn.textContent = "★";
          btn.classList.add("on");
        } else {
          btn.textContent = "☆";
          btn.classList.remove("on");
        }
      });
    }

    for (let i = 1; i <= 5; i++) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "star-btn";
      btn.textContent = "☆";
      btn.addEventListener("click", () => {
        if (!currentRoomId) return;
        p.myScore = i;
        updateStars(i);
        socket.emit("voteSentence", {
          roomId: currentRoomId,
          targetId: p.id,
          score: i
        });
      });
      starsWrap.appendChild(btn);
      starButtons.push(btn);
    }

    updateStars(p.myScore || 0);

    voteRow.appendChild(label);
    voteRow.appendChild(starsWrap);
    item.appendChild(voteRow);
  }

  list.appendChild(item);

  // 아래쪽에 이전/다음 네비게이션
  if (revealPlayers.length > 1) {
    const nav = document.createElement("div");
    nav.className = "reveal-nav";

    const info = document.createElement("span");
    info.textContent = `${revealIndex + 1} / ${revealPlayers.length} 문장`;

    const btnWrap = document.createElement("div");
    btnWrap.style.display = "flex";
    btnWrap.style.gap = "6px";

    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.className = "btn outline small";
    prevBtn.textContent = "이전";
    prevBtn.disabled = revealIndex === 0;
    prevBtn.addEventListener("click", () => {
      if (revealIndex > 0) {
        revealIndex -= 1;
        renderCurrentRevealItem();
      }
    });

    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.className = "btn outline small";
    nextBtn.textContent = "다음";
    nextBtn.disabled = revealIndex >= revealPlayers.length - 1;
    nextBtn.addEventListener("click", () => {
      if (revealIndex < revealPlayers.length - 1) {
        revealIndex += 1;
        renderCurrentRevealItem();
      }
    });

    btnWrap.appendChild(prevBtn);
    btnWrap.appendChild(nextBtn);

    nav.appendChild(info);
    nav.appendChild(btnWrap);
    list.appendChild(nav);
  }
}

// 플레이어 목록: 방장이면 '강퇴' 버튼 추가
function renderPlayers(room) {
  const list = $("#playerList");
  list.innerHTML = "";
  if (!room || !room.players) return;
  const players = room.players;
  players.forEach((p) => {
    const row = document.createElement("div");
    row.className = "player-row";
    if (p.id === myId) row.classList.add("me");

    const dot = document.createElement("div");
    dot.className = "player-dot";

    const name = document.createElement("div");
    name.className = "player-name";
    name.textContent = p.nickname;

    const role = document.createElement("div");
    role.className = "badge-role";
    if (room.hostId === p.id) {
      role.classList.add("host");
      role.textContent = "방장";
    } else if (p.role === "spectator") {
      role.classList.add("spectator");
      role.textContent = "관전";
    } else {
      role.textContent = "플레이어";
    }

    const submitted = document.createElement("div");
    submitted.className = "badge-submitted";
    if (room.phase === "writing") {
      submitted.textContent = p.hasSubmitted ? "제출 완료" : "작성 중";
      if (!p.hasSubmitted) submitted.classList.add("waiting");
    } else {
      submitted.textContent = p.role === "player" ? `${p.score}점` : "-";
    }

    row.appendChild(dot);
    row.appendChild(name);
    row.appendChild(role);
    row.appendChild(submitted);

    // 대기 상태 + 내가 방장일 때만 강퇴 버튼 보이기
    if (room.hostId === myId && p.id !== myId && room.phase === "waiting") {
      const kickBtn = document.createElement("button");
      kickBtn.className = "btn outline small";
      kickBtn.textContent = "강퇴";
      kickBtn.style.marginLeft = "auto";
      kickBtn.style.fontSize = "0.7rem";
      kickBtn.addEventListener("click", () => {
        if (!currentRoomId) return;
        const ok = confirm(`${p.nickname} 님을 방에서 내보낼까요?`);
        if (!ok) return;
        socket.emit("kickPlayer", {
          roomId: currentRoomId,
          targetId: p.id
        });
      });
      row.appendChild(kickBtn);
    }

    list.appendChild(row);
  });
}

// 서버에서 'kicked' 신호 오면 로비로 보내기
if (typeof socket !== "undefined") {
  socket.on("kicked", ({ roomId, reason }) => {
    if (currentRoomId === roomId) {
      currentRoomId = null;
      try {
        showSection("lobbyScreen");
      } catch (e) {}
      try {
        showModal(reason || "방에서 강퇴되었어요.");
      } catch (e) {}
    }
  });
}
