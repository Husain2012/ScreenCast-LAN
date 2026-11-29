(() => {
  'use strict';

  const ICE_CONFIG = {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
    ],
  };

  // DOM References
  const btnModeReceiver = document.getElementById('btnModeReceiver');
  const btnModeSender = document.getElementById('btnModeSender');
  const btnNewRoomTop = document.getElementById('btnNewRoomTop');

  const receiverView = document.getElementById('receiverView');
  const receiverPairingState = document.getElementById('receiverPairingState');
  const receiverStageState = document.getElementById('receiverStageState');
  const networkPolicyNotice = document.getElementById('networkPolicyNotice');
  const roomCodeDisplay = document.getElementById('roomCodeDisplay');
  const btnCopyJoinLink = document.getElementById('btnCopyJoinLink');
  const btnRegenerateCode = document.getElementById('btnRegenerateCode');
  const copyFeedback = document.getElementById('copyFeedback');
  const qrImage = document.getElementById('qrImage');
  const qrSkeleton = document.getElementById('qrSkeleton');
  const joinUrlText = document.getElementById('joinUrlText');

  const receiverLiveDot = document.getElementById('receiverLiveDot');
  const receiverStatusText = document.getElementById('receiverStatusText');
  const stageRoomCode = document.getElementById('stageRoomCode');
  const metricResolution = document.getElementById('metricResolution');
  const metricFps = document.getElementById('metricFps');
  const metricBitrate = document.getElementById('metricBitrate');
  const btnToggleMute = document.getElementById('btnToggleMute');
  const btnFullscreen = document.getElementById('btnFullscreen');
  const btnKickPeer = document.getElementById('btnKickPeer');
  const videoViewport = document.getElementById('videoViewport');
  const remoteVideo = document.getElementById('remoteVideo');
  const waitingStreamOverlay = document.getElementById('waitingStreamOverlay');
  const btnUnmutePrompt = document.getElementById('btnUnmutePrompt');

  const senderView = document.getElementById('senderView');
  const senderJoinCard = document.getElementById('senderJoinCard');
  const senderControlCard = document.getElementById('senderControlCard');
  const joinRoomForm = document.getElementById('joinRoomForm');
  const roomCodeInput = document.getElementById('roomCodeInput');
  const btnJoinRoom = document.getElementById('btnJoinRoom');
  const senderErrorAlert = document.getElementById('senderErrorAlert');
  const senderErrorTitle = document.getElementById('senderErrorTitle');
  const senderErrorMessage = document.getElementById('senderErrorMessage');

  const senderVerifiedText = document.getElementById('senderVerifiedText');
  const senderConnectedCode = document.getElementById('senderConnectedCode');
  const btnLeaveRoom = document.getElementById('btnLeaveRoom');
  const senderCapabilityNotice = document.getElementById('senderCapabilityNotice');
  const senderStreamError = document.getElementById('senderStreamError');
  const senderStreamErrorText = document.getElementById('senderStreamErrorText');
  const btnStartScreenShare = document.getElementById('btnStartScreenShare');
  const btnStartCameraShare = document.getElementById('btnStartCameraShare');
  const btnStopShare = document.getElementById('btnStopShare');
  const localPreviewBox = document.getElementById('localPreviewBox');
  const localPreviewLabel = document.getElementById('localPreviewLabel');
  const localPreviewVideo = document.getElementById('localPreviewVideo');

  // Application State
  const socket = io();
  let currentMode = 'receiver';
  let activeRoomCode = null;
  let isCreatingRoom = false;
  let currentJoinUrl = '';
  let peerConnection = null;
  let localMediaStream = null;
  let pendingIceCandidates = [];
  let statsTimer = null;
  let prevBytesReceived = 0;
  let prevStatsTimestamp = 0;

  function isMobileDevice() {
    return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
  }

  function supportsDisplayMedia() {
    return Boolean(
      navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function'
    );
  }

  function setMode(mode) {
    const previousMode = currentMode;
    currentMode = mode;
    const isReceiver = mode === 'receiver';

    btnModeReceiver.classList.toggle('is-active', isReceiver);
    btnModeSender.classList.toggle('is-active', !isReceiver);
    receiverView.hidden = !isReceiver;
    senderView.hidden = isReceiver;
    btnNewRoomTop.hidden = !isReceiver;

    if (previousMode !== mode && activeRoomCode) {
      stopLocalStream(false);
      closePeerConnection();
      socket.emit('room:leave');
      activeRoomCode = null;
    }

    if (isReceiver) {
      if (!activeRoomCode && !isCreatingRoom && socket.connected) {
        createReceiverRoom();
      }
    } else {
      senderControlCard.hidden = true;
      senderJoinCard.hidden = false;
      clearSenderError();
      if (!supportsDisplayMedia()) {
        senderCapabilityNotice.hidden = false;
      }
    }
  }

  // ==================== PEER CONNECTION HELPERS ====================
  function closePeerConnection() {
    if (statsTimer) {
      clearInterval(statsTimer);
      statsTimer = null;
    }
    prevBytesReceived = 0;
    prevStatsTimestamp = 0;
    pendingIceCandidates = [];

    if (peerConnection) {
      peerConnection.onicecandidate = null;
      peerConnection.ontrack = null;
      peerConnection.onconnectionstatechange = null;
      peerConnection.close();
      peerConnection = null;
    }

    if (remoteVideo.srcObject) {
      remoteVideo.srcObject = null;
    }
    resetMetricsDisplay();
  }

  function resetMetricsDisplay() {
    metricResolution.textContent = '-- × --';
    metricFps.textContent = '-- fps';
    metricBitrate.textContent = '-- kbps';
  }

  async function flushPendingIceCandidates() {
    if (!peerConnection || !peerConnection.remoteDescription) return;
    const queued = pendingIceCandidates.slice();
    pendingIceCandidates = [];
    for (const candidate of queued) {
      try {
        await peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (_err) {
        // Ignore stale ICE candidates during renegotiation
      }
    }
  }

  // ==================== RECEIVER LOGIC ====================
  function createReceiverRoom() {
    if (isCreatingRoom) return;
    isCreatingRoom = true;
    qrImage.hidden = true;
    qrSkeleton.hidden = false;
    roomCodeDisplay.textContent = '------';
    copyFeedback.textContent = '';

    socket.emit('room:create', (res) => {
      isCreatingRoom = false;
      if (!res || !res.ok) {
        roomCodeDisplay.textContent = 'ERR';
        return;
      }

      activeRoomCode = res.roomCode;
      currentJoinUrl = res.joinUrl;
      roomCodeDisplay.textContent = res.roomCode;
      stageRoomCode.textContent = res.roomCode;
      joinUrlText.textContent = res.joinUrl;

      qrImage.src = res.qrDataUrl;
      qrImage.hidden = false;
      qrSkeleton.hidden = true;

      networkPolicyNotice.textContent = res.strictSameNetwork
        ? `حماية الشبكة المحلية مفعّلة (${res.networkHint}) · نفس شبكة Wi-Fi مطلوبة`
        : 'وضع الاختبار المرن مفعّل · التحقق من تطابق IP معطّل';

      receiverPairingState.hidden = false;
      receiverStageState.hidden = true;
    });
  }

  function startReceiverStatsLoop() {
    if (statsTimer) clearInterval(statsTimer);
    prevBytesReceived = 0;
    prevStatsTimestamp = 0;

    statsTimer = setInterval(async () => {
      if (!peerConnection) return;
      try {
        const stats = await peerConnection.getStats();
        stats.forEach((report) => {
          if (report.type === 'inbound-rtp' && report.kind === 'video') {
            if (report.frameWidth && report.frameHeight) {
              metricResolution.textContent = `${report.frameWidth} × ${report.frameHeight}`;
            }
            if (typeof report.framesPerSecond === 'number') {
              metricFps.textContent = `${Math.round(report.framesPerSecond)} fps`;
            }
            if (typeof report.bytesReceived === 'number' && report.timestamp) {
              if (prevStatsTimestamp > 0 && report.timestamp > prevStatsTimestamp) {
                const deltaBytes = report.bytesReceived - prevBytesReceived;
                const deltaSec = (report.timestamp - prevStatsTimestamp) / 1000;
                const kbps = Math.max(0, Math.round((deltaBytes * 8) / deltaSec / 1000));
                metricBitrate.textContent =
                  kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbps` : `${kbps} kbps`;
              }
              prevBytesReceived = report.bytesReceived;
              prevStatsTimestamp = report.timestamp;
            }
          }
        });
      } catch (_err) {
        // Ignore transient stats read error
      }
    }, 1500);
  }

  function setupReceiverPeerConnection() {
    closePeerConnection();
    peerConnection = new RTCPeerConnection(ICE_CONFIG);

    peerConnection.onicecandidate = (event) => {
      if (event.candidate) {
        socket.emit('webrtc:ice-candidate', {
          candidate: event.candidate.toJSON(),
        });
      }
    };

    peerConnection.ontrack = async (event) => {
      const stream =
        event.streams && event.streams[0]
          ? event.streams[0]
          : new MediaStream([event.track]);

      remoteVideo.srcObject = stream;
      waitingStreamOverlay.hidden = true;
      receiverLiveDot.hidden = false;
      btnToggleMute.disabled = false;

      const hasAudio = stream.getAudioTracks().length > 0;
      if (!hasAudio) {
        btnToggleMute.textContent = 'لا يوجد صوت';
        btnToggleMute.disabled = true;
      } else {
        updateMuteButtonLabel();
      }

      try {
        await remoteVideo.play();
        btnUnmutePrompt.hidden = true;
      } catch (_err) {
        // Fallback if browser blocks unmuted autoplay
        remoteVideo.muted = true;
        updateMuteButtonLabel();
        await remoteVideo.play().catch(() => {});
        if (hasAudio) {
          btnUnmutePrompt.hidden = false;
        }
      }

      startReceiverStatsLoop();
    };

    peerConnection.onconnectionstatechange = () => {
      if (!peerConnection) return;
      const state = peerConnection.connectionState;
      if (state === 'connected') {
        receiverLiveDot.hidden = false;
        receiverStatusText.textContent = 'متصل · بث مباشر';
      } else if (state === 'connecting') {
        receiverStatusText.textContent = 'جاري تأسيس اتصال WebRTC...';
      } else if (state === 'disconnected' || state === 'failed') {
        receiverLiveDot.hidden = true;
        receiverStatusText.textContent = 'انقطع البث · بانتظار إعادة الإرسال';
        waitingStreamOverlay.hidden = false;
      }
    };
  }

  function updateMuteButtonLabel() {
    btnToggleMute.textContent = remoteVideo.muted ? 'تشغيل الصوت' : 'كتم الصوت';
  }

  // ==================== SENDER LOGIC ====================
  function showSenderError(title, message) {
    senderErrorTitle.textContent = title;
    senderErrorMessage.textContent = message;
    senderErrorAlert.hidden = false;
  }

  function clearSenderError() {
    senderErrorAlert.hidden = true;
    senderErrorMessage.textContent = '';
  }

  function joinRoomAsSender(code) {
    clearSenderError();
    const cleaned = (code || '').trim();
    if (!/^\d{6}$/.test(cleaned)) {
      showSenderError('رمز غير مكتمل', 'يرجى إدخال رمز غرفة مكون من 6 أرقام.');
      return;
    }

    btnJoinRoom.disabled = true;
    btnJoinRoom.textContent = 'جاري التحقق والاتصال...';

    socket.emit('room:join', { roomCode: cleaned }, (res) => {
      btnJoinRoom.disabled = false;
      btnJoinRoom.textContent = 'اتصال بالغرفة';

      if (!res || !res.ok) {
        showSenderError(
          res?.code === 'DIFFERENT_NETWORK' ? 'الشبكة غير متطابقة' : 'تعذر الاتصال بالغرفة',
          res?.error || 'حدث خطأ غير متوقع أثناء الاتصال.'
        );
        return;
      }

      activeRoomCode = res.roomCode;
      senderConnectedCode.textContent = res.roomCode;
      senderVerifiedText.textContent = res.strictSameNetwork
        ? 'تم التحقق من نفس شبكة Wi-Fi'
        : 'متصل بالغرفة';

      senderJoinCard.hidden = true;
      senderControlCard.hidden = false;
      senderStreamError.hidden = true;
      senderCapabilityNotice.hidden = supportsDisplayMedia();
    });
  }

  function stopLocalStream(notifyPeer = true) {
    if (localMediaStream) {
      localMediaStream.getTracks().forEach((track) => track.stop());
      localMediaStream = null;
    }
    localPreviewVideo.srcObject = null;
    localPreviewBox.hidden = true;
    btnStopShare.hidden = true;
    btnStartScreenShare.hidden = false;
    btnStartCameraShare.hidden = false;

    if (notifyPeer && currentMode === 'sender') {
      socket.emit('stream:stopped');
    }
    closePeerConnection();
  }

  async function startBroadcast(mode) {
    senderStreamError.hidden = true;
    stopLocalStream(false);

    try {
      if (mode === 'screen') {
        if (!supportsDisplayMedia()) {
          senderCapabilityNotice.hidden = false;
          throw new Error(
            'متصفح الهاتف الحالي لا يدعم مشاركة الشاشة. استخدم زر مشاركة الكاميرا البديل.'
          );
        }
        localMediaStream = await navigator.mediaDevices.getDisplayMedia({
          video: {
            frameRate: { ideal: 60, max: 60 },
          },
          audio: true,
        });
        localPreviewLabel.textContent = 'يتم الآن بث شاشة الهاتف مباشرة';
      } else {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          throw new Error('المتصفح لا يدعم الوصول إلى الكاميرا.');
        }
        localMediaStream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: 'environment',
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: true,
        });
        localPreviewLabel.textContent = 'يتم الآن بث الكاميرا مباشرة';
      }

      // Listen for user stopping share from native browser bar
      const videoTrack = localMediaStream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.addEventListener('ended', () => {
          stopLocalStream(true);
        });
      }

      localPreviewVideo.srcObject = localMediaStream;
      localPreviewBox.hidden = false;
      btnStopShare.hidden = false;
      btnStartScreenShare.hidden = true;
      btnStartCameraShare.hidden = true;

      // Setup WebRTC PeerConnection & send SDP Offer
      peerConnection = new RTCPeerConnection(ICE_CONFIG);

      localMediaStream.getTracks().forEach((track) => {
        peerConnection.addTrack(track, localMediaStream);
      });

      peerConnection.onicecandidate = (event) => {
        if (event.candidate) {
          socket.emit('webrtc:ice-candidate', {
            candidate: event.candidate.toJSON(),
          });
        }
      };

      const offer = await peerConnection.createOffer();
      await peerConnection.setLocalDescription(offer);

      socket.emit('webrtc:offer', {
        sdp: peerConnection.localDescription,
        mode,
      });
    } catch (err) {
      stopLocalStream(false);
      senderStreamErrorText.textContent =
        err?.name === 'NotAllowedError'
          ? 'تم رفض الإذن بمشاركة الشاشة أو الكاميرا.'
          : err?.message || 'تعذر بدء مشاركة الوسائط.';
      senderStreamError.hidden = false;
    }
  }

  // ==================== SOCKET SIGNALING HANDLERS ====================
  socket.on('connect', () => {
    if (currentMode === 'receiver' && !activeRoomCode) {
      createReceiverRoom();
    }
  });

  socket.on('peer:joined', (info) => {
    if (currentMode !== 'receiver') return;
    receiverPairingState.hidden = true;
    receiverStageState.hidden = false;
    waitingStreamOverlay.hidden = false;
    receiverLiveDot.hidden = true;
    receiverStatusText.textContent = info?.networkVerified
      ? 'الهاتف متصل (نفس الشبكة) · بانتظار بدء البث'
      : 'الهاتف متصل · بانتظار بدء البث';
  });

  socket.on('peer:left', () => {
    if (currentMode !== 'receiver') return;
    closePeerConnection();
    receiverLiveDot.hidden = true;
    receiverPairingState.hidden = false;
    receiverStageState.hidden = true;
  });

  socket.on('stream:stopped', () => {
    if (currentMode !== 'receiver') return;
    closePeerConnection();
    receiverLiveDot.hidden = true;
    receiverStatusText.textContent = 'توقف البث من الهاتف · بانتظار إعادة التشغيل';
    waitingStreamOverlay.hidden = false;
    btnToggleMute.disabled = true;
  });

  socket.on('room:closed', (data) => {
    if (currentMode !== 'sender') return;
    stopLocalStream(false);
    activeRoomCode = null;
    senderControlCard.hidden = true;
    senderJoinCard.hidden = false;
    showSenderError('انتهت الجلسة', data?.reason || 'تم إغلاق الغرفة.');
  });

  socket.on('room:kicked', (data) => {
    if (currentMode !== 'sender') return;
    stopLocalStream(false);
    activeRoomCode = null;
    senderControlCard.hidden = true;
    senderJoinCard.hidden = false;
    showSenderError('تم قطع الاتصال', data?.reason || 'تم إنهاء الاتصال من الكمبيوتر.');
  });

  socket.on('webrtc:offer', async (data) => {
    if (currentMode !== 'receiver' || !data?.sdp) return;
    setupReceiverPeerConnection();

    try {
      await peerConnection.setRemoteDescription(new RTCSessionDescription(data.sdp));
      await flushPendingIceCandidates();

      const answer = await peerConnection.createAnswer();
      await peerConnection.setLocalDescription(answer);

      socket.emit('webrtc:answer', {
        sdp: peerConnection.localDescription,
      });

      receiverStatusText.textContent =
        data.mode === 'camera' ? 'متصل · بث الكاميرا مباشر' : 'متصل · بث الشاشة مباشر';
    } catch (_err) {
      receiverStatusText.textContent = 'فشل تأسيس البث، حاول إعادة المشاركة من الهاتف';
    }
  });

  socket.on('webrtc:answer', async (data) => {
    if (currentMode !== 'sender' || !peerConnection || !data?.sdp) return;
    try {
      await peerConnection.setRemoteDescription(new RTCSessionDescription(data.sdp));
      await flushPendingIceCandidates();
    } catch (_err) {
      // Ignore SDP error on stale session
    }
  });

  socket.on('webrtc:ice-candidate', async (data) => {
    if (!data?.candidate) return;
    if (!peerConnection || !peerConnection.remoteDescription) {
      pendingIceCandidates.push(data.candidate);
      return;
    }
    try {
      await peerConnection.addIceCandidate(new RTCIceCandidate(data.candidate));
    } catch (_err) {
      // Ignore late candidate
    }
  });

  // ==================== UI EVENT LISTENERS ====================
  btnModeReceiver.addEventListener('click', () => setMode('receiver'));
  btnModeSender.addEventListener('click', () => setMode('sender'));

  btnNewRoomTop.addEventListener('click', () => {
    closePeerConnection();
    createReceiverRoom();
  });

  btnRegenerateCode.addEventListener('click', () => {
    closePeerConnection();
    createReceiverRoom();
  });

  btnCopyJoinLink.addEventListener('click', async () => {
    if (!currentJoinUrl) return;
    try {
      await navigator.clipboard.writeText(currentJoinUrl);
      copyFeedback.textContent = 'تم نسخ رابط الاتصال المباشر.';
    } catch (_err) {
      copyFeedback.textContent = currentJoinUrl;
    }
    setTimeout(() => {
      copyFeedback.textContent = '';
    }, 3000);
  });

  btnToggleMute.addEventListener('click', () => {
    remoteVideo.muted = !remoteVideo.muted;
    btnUnmutePrompt.hidden = true;
    updateMuteButtonLabel();
  });

  btnUnmutePrompt.addEventListener('click', () => {
    remoteVideo.muted = false;
    btnUnmutePrompt.hidden = true;
    updateMuteButtonLabel();
  });

  btnFullscreen.addEventListener('click', async () => {
    if (!document.fullscreenElement) {
      await videoViewport.requestFullscreen().catch(() => {});
    } else {
      await document.exitFullscreen().catch(() => {});
    }
  });

  document.addEventListener('fullscreenchange', () => {
    btnFullscreen.textContent = document.fullscreenElement
      ? 'خروج من ملء الشاشة'
      : 'ملء الشاشة';
  });

  btnKickPeer.addEventListener('click', () => {
    closePeerConnection();
    socket.emit('peer:kick');
  });

  joinRoomForm.addEventListener('submit', (e) => {
    e.preventDefault();
    joinRoomAsSender(roomCodeInput.value);
  });

  roomCodeInput.addEventListener('input', () => {
    roomCodeInput.value = roomCodeInput.value.replace(/\D/g, '').slice(0, 6);
    if (roomCodeInput.value.length === 6) {
      clearSenderError();
    }
  });

  btnStartScreenShare.addEventListener('click', () => startBroadcast('screen'));
  btnStartCameraShare.addEventListener('click', () => startBroadcast('camera'));
  btnStopShare.addEventListener('click', () => stopLocalStream(true));

  btnLeaveRoom.addEventListener('click', () => {
    stopLocalStream(true);
    socket.emit('room:leave');
    activeRoomCode = null;
    senderControlCard.hidden = true;
    senderJoinCard.hidden = false;
  });

  // ==================== INITIALIZATION ====================
  const params = new URLSearchParams(window.location.search);
  const urlRoom = params.get('room');

  if (urlRoom && /^\d{6}$/.test(urlRoom)) {
    setMode('sender');
    roomCodeInput.value = urlRoom;
    joinRoomAsSender(urlRoom);
  } else if (isMobileDevice()) {
    setMode('sender');
  } else {
    setMode('receiver');
  }
})();
