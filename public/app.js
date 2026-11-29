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
  const remoteSnapshotImage = document.getElementById('remoteSnapshotImage');
  const waitingStreamOverlay = document.getElementById('waitingStreamOverlay');
  const waitingTitle = document.getElementById('waitingTitle');
  const waitingDesc = document.getElementById('waitingDesc');
  const receiverFallbackNote = document.getElementById('receiverFallbackNote');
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
  const senderStreamStateText = document.getElementById('senderStreamStateText');
  const btnLeaveRoom = document.getElementById('btnLeaveRoom');
  const senderCapabilityNotice = document.getElementById('senderCapabilityNotice');
  const senderFallbackTitle = document.getElementById('senderFallbackTitle');
  const senderFallbackReasonText = document.getElementById('senderFallbackReasonText');
  const senderStreamError = document.getElementById('senderStreamError');
  const senderStreamErrorText = document.getElementById('senderStreamErrorText');
  const primaryScreenShareBlock = document.getElementById('primaryScreenShareBlock');
  const fallbackCameraSection = document.getElementById('fallbackCameraSection');
  const btnStartScreenShare = document.getElementById('btnStartScreenShare');
  const btnFacingBack = document.getElementById('btnFacingBack');
  const btnFacingFront = document.getElementById('btnFacingFront');
  const btnStartCameraShare = document.getElementById('btnStartCameraShare');
  const activeBroadcastControls = document.getElementById('activeBroadcastControls');
  const btnSwitchLiveCamera = document.getElementById('btnSwitchLiveCamera');
  const btnStopShare = document.getElementById('btnStopShare');
  const localPreviewBox = document.getElementById('localPreviewBox');
  const localPreviewLabel = document.getElementById('localPreviewLabel');
  const localPreviewVideo = document.getElementById('localPreviewVideo');
  const snapshotFileInput = document.getElementById('snapshotFileInput');
  const btnSendSnapshot = document.getElementById('btnSendSnapshot');
  const snapshotStatusText = document.getElementById('snapshotStatusText');

  // Application State
  const socket = io();
  let currentMode = 'receiver';
  let activeRoomCode = null;
  let isCreatingRoom = false;
  let currentJoinUrl = '';
  let peerConnection = null;
  let localMediaStream = null;
  let activeBroadcastType = null; // 'screen' | 'camera-back' | 'camera-front' | null
  let selectedCameraFacing = 'environment'; // 'environment' | 'user'
  let fallbackReasonMessage = '';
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

  function getStreamModeLabel(mode) {
    if (mode === 'screen') return 'مشاركة الشاشة';
    if (mode === 'camera-back') return 'الكاميرا الخلفية';
    if (mode === 'camera-front') return 'الكاميرا الأمامية';
    if (mode === 'snapshot') return 'عرض لقطة من الهاتف';
    return 'الوضع البديل';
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
      evaluateScreenShareCapability(false);
    }
  }

  // ==================== CAPABILITY & FALLBACK HANDLING ====================
  function activateFallbackMode(title, reason, notifyHost = true) {
    fallbackReasonMessage = reason;
    senderFallbackTitle.textContent = title;
    senderFallbackReasonText.textContent = reason;
    senderCapabilityNotice.hidden = false;
    primaryScreenShareBlock.hidden = true;
    senderStreamStateText.textContent = 'الحالة: الوضع البديل مفعّل (الكاميرا أو إرسال لقطة)';

    if (notifyHost && activeRoomCode) {
      socket.emit('stream:status', {
        state: 'fallback',
        reason,
      });
    }
  }

  function evaluateScreenShareCapability(notifyHost = true) {
    if (!supportsDisplayMedia()) {
      activateFallbackMode(
        'متصفح الهاتف لا يدعم مشاركة الشاشة',
        'تم التبديل تلقائياً إلى الوضع البديل لأن هذا المتصفح لا يوفّر واجهة getDisplayMedia. يمكنك بث الكاميرا فوراً أو إرسال لقطة شاشة.',
        notifyHost
      );
      return false;
    }
    senderCapabilityNotice.hidden = true;
    primaryScreenShareBlock.hidden = false;
    fallbackReasonMessage = '';
    return true;
  }

  function classifyDisplayMediaError(err) {
    const name = err?.name || '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return {
        title: 'تم رفض إذن مشاركة الشاشة',
        reason:
          'تم التبديل إلى الوضع البديل بعد رفض الإذن. يمكنك الآن بث الكاميرا الخلفية أو الأمامية أو إرسال لقطة للكمبيوتر دون انقطاع الاتصال.',
      };
    }
    if (name === 'NotSupportedError' || name === 'TypeError') {
      return {
        title: 'مشاركة الشاشة غير مدعومة على هذا الجهاز',
        reason:
          'رفض متصفح الهاتف التقاط شاشة النظام (NotSupportedError). تم التبديل تلقائياً إلى الوضع البديل لتتمكن من استخدام بث الكاميرا أو إرسال لقطات.',
      };
    }
    if (name === 'AbortError') {
      return {
        title: 'تم إلغاء مشاركة الشاشة',
        reason:
          'تم إلغاء اختيار الشاشة. يمكنك إعادة المحاولة أو استخدام بث الكاميرا بدلاً من الشاشة أدناه.',
      };
    }
    return {
      title: 'تعذر مشاركة الشاشة عبر المتصفح',
      reason:
        'تعذر الوصول لالتقاط الشاشة في هذا المتصفح. تم تفعيل الوضع البديل لاستخدام بث الكاميرا أو مشاركة الصور.',
    };
  }

  function updateCameraFacingUI(facing) {
    selectedCameraFacing = facing;
    btnFacingBack.classList.toggle('is-active', facing === 'environment');
    btnFacingFront.classList.toggle('is-active', facing === 'user');
    btnSwitchLiveCamera.textContent =
      facing === 'environment'
        ? 'تبديل إلى الكاميرا الأمامية'
        : 'تبديل إلى الكاميرا الخلفية';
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

      remoteSnapshotImage.hidden = true;
      remoteVideo.hidden = false;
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
      snapshotStatusText.textContent = '';
      senderStreamStateText.textContent = 'الحالة: متصل بالغرفة وجاهز للبث';

      evaluateScreenShareCapability(true);
    });
  }

  function stopLocalStream(notifyPeer = true) {
    if (localMediaStream) {
      localMediaStream.getTracks().forEach((track) => track.stop());
      localMediaStream = null;
    }
    activeBroadcastType = null;
    localPreviewVideo.srcObject = null;
    localPreviewBox.hidden = true;
    activeBroadcastControls.hidden = true;
    btnSwitchLiveCamera.hidden = true;
    fallbackCameraSection.hidden = false;

    if (supportsDisplayMedia() && !fallbackReasonMessage) {
      primaryScreenShareBlock.hidden = false;
      senderStreamStateText.textContent = 'الحالة: جاهز لبدء البث';
    } else if (fallbackReasonMessage) {
      senderStreamStateText.textContent = 'الحالة: الوضع البديل مفعّل';
    } else {
      senderStreamStateText.textContent = 'الحالة: جاهز لبدء البث';
    }

    if (notifyPeer && currentMode === 'sender' && activeRoomCode) {
      socket.emit('stream:stopped');
    }
    closePeerConnection();
  }

  async function startBroadcast(requestedMode) {
    senderStreamError.hidden = true;

    if (requestedMode === 'screen') {
      if (!supportsDisplayMedia()) {
        activateFallbackMode(
          'متصفح الهاتف لا يدعم مشاركة الشاشة',
          'تم التبديل تلقائياً إلى الوضع البديل لأن المتصفح لا يدعم getDisplayMedia. يمكنك بث الكاميرا مباشرة أو إرسال لقطة.',
          true
        );
        return;
      }
    }

    stopLocalStream(false);

    try {
      let broadcastMode = requestedMode;

      if (requestedMode === 'screen') {
        try {
          localMediaStream = await navigator.mediaDevices.getDisplayMedia({
            video: {
              frameRate: { ideal: 60, max: 60 },
            },
            audio: true,
          });
          localPreviewLabel.textContent = 'بث مباشر: مشاركة شاشة الهاتف';
          senderStreamStateText.textContent = 'البث الحالي: مشاركة الشاشة';
          broadcastMode = 'screen';
        } catch (screenErr) {
          const classified = classifyDisplayMediaError(screenErr);
          activateFallbackMode(classified.title, classified.reason, true);
          return;
        }
      } else {
        const facing =
          requestedMode === 'camera-front'
            ? 'user'
            : requestedMode === 'camera-back'
            ? 'environment'
            : selectedCameraFacing;

        updateCameraFacingUI(facing);

        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          throw new Error('المتصفح لا يدعم الوصول إلى الكاميرا (getUserMedia).');
        }

        localMediaStream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: facing },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: true,
        });

        broadcastMode = facing === 'user' ? 'camera-front' : 'camera-back';
        const modeLabel = getStreamModeLabel(broadcastMode);
        localPreviewLabel.textContent = `بث مباشر: ${modeLabel}`;
        senderStreamStateText.textContent = fallbackReasonMessage
          ? `البث الحالي: ${modeLabel} (وضع بديل)`
          : `البث الحالي: ${modeLabel}`;
      }

      activeBroadcastType = broadcastMode;

      const videoTrack = localMediaStream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.addEventListener('ended', () => {
          stopLocalStream(true);
        });
      }

      localPreviewVideo.srcObject = localMediaStream;
      localPreviewBox.hidden = false;
      activeBroadcastControls.hidden = false;
      primaryScreenShareBlock.hidden = true;
      fallbackCameraSection.hidden = true;
      btnSwitchLiveCamera.hidden = broadcastMode === 'screen';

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
        mode: broadcastMode,
        fallbackReason: fallbackReasonMessage,
      });
    } catch (err) {
      stopLocalStream(false);
      senderStreamErrorText.textContent =
        err?.name === 'NotAllowedError'
          ? 'تم رفض إذن استخدام الكاميرا أو الميكروفون.'
          : err?.message || 'تعذر تشغيل الكاميرا على هذا الجهاز.';
      senderStreamError.hidden = false;
    }
  }

  async function switchLiveCamera() {
    if (!peerConnection || !localMediaStream) return;
    if (activeBroadcastType === 'screen') return;

    const nextFacing = selectedCameraFacing === 'environment' ? 'user' : 'environment';
    const nextMode = nextFacing === 'user' ? 'camera-front' : 'camera-back';
    senderStreamError.hidden = true;
    btnSwitchLiveCamera.disabled = true;

    try {
      const nextStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: nextFacing },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });

      const newVideoTrack = nextStream.getVideoTracks()[0];
      const videoSender = peerConnection
        .getSenders()
        .find((sender) => sender.track && sender.track.kind === 'video');

      if (!videoSender || typeof videoSender.replaceTrack !== 'function') {
        nextStream.getTracks().forEach((t) => t.stop());
        btnSwitchLiveCamera.disabled = false;
        await startBroadcast(nextMode);
        return;
      }

      await videoSender.replaceTrack(newVideoTrack);

      // Stop old video track and swap into localMediaStream
      const oldVideoTracks = localMediaStream.getVideoTracks();
      oldVideoTracks.forEach((oldTrack) => {
        localMediaStream.removeTrack(oldTrack);
        oldTrack.stop();
      });
      localMediaStream.addTrack(newVideoTrack);
      localPreviewVideo.srcObject = localMediaStream;

      newVideoTrack.addEventListener('ended', () => {
        stopLocalStream(true);
      });

      activeBroadcastType = nextMode;
      updateCameraFacingUI(nextFacing);
      const modeLabel = getStreamModeLabel(nextMode);
      localPreviewLabel.textContent = `بث مباشر: ${modeLabel}`;
      senderStreamStateText.textContent = fallbackReasonMessage
        ? `البث الحالي: ${modeLabel} (وضع بديل)`
        : `البث الحالي: ${modeLabel}`;

      socket.emit('stream:status', {
        state: nextMode,
        reason: fallbackReasonMessage,
      });
    } catch (err) {
      senderStreamErrorText.textContent =
        err?.message || 'تعذر التبديل إلى الكاميرا الأخرى على هذا الجهاز.';
      senderStreamError.hidden = false;
    } finally {
      btnSwitchLiveCamera.disabled = false;
    }
  }

  function resizeImageToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('تعذر قراءة الملف المختار.'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('الملف المختار ليس صورة صالحة.'));
        img.onload = () => {
          const maxDim = 1600;
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            const scale = Math.min(maxDim / width, maxDim / height);
            width = Math.round(width * scale);
            height = Math.round(height * scale);
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, width, height);
          resolve(canvas.toDataURL('image/jpeg', 0.86));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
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
    remoteSnapshotImage.hidden = true;
    remoteVideo.hidden = false;
    waitingStreamOverlay.hidden = false;
    waitingTitle.textContent = 'تم اقتران الهاتف بنجاح';
    waitingDesc.textContent =
      'اضغط على زر «بدء مشاركة الشاشة» أو اختر أحد الأوضاع البديلة على هاتفك لبدء العرض هنا.';
    receiverFallbackNote.hidden = true;
    receiverLiveDot.hidden = true;
    receiverStatusText.textContent = info?.networkVerified
      ? 'الهاتف متصل (نفس الشبكة) · بانتظار بدء البث'
      : 'الهاتف متصل · بانتظار بدء البث';
  });

  socket.on('peer:left', () => {
    if (currentMode !== 'receiver') return;
    closePeerConnection();
    remoteSnapshotImage.hidden = true;
    receiverFallbackNote.hidden = true;
    receiverLiveDot.hidden = true;
    receiverPairingState.hidden = false;
    receiverStageState.hidden = true;
  });

  socket.on('stream:status', (data) => {
    if (currentMode !== 'receiver' || !data) return;
    if (data.state === 'fallback') {
      receiverStatusText.textContent = 'الهاتف في الوضع البديل · بانتظار بث الكاميرا أو لقطة';
      if (data.reason) {
        receiverFallbackNote.textContent = `سبب التبديل على الهاتف: ${data.reason}`;
        receiverFallbackNote.hidden = false;
      }
      return;
    }

    const label = getStreamModeLabel(data.state);
    receiverStatusText.textContent = data.reason
      ? `متصل · ${label} (وضع بديل)`
      : `متصل · ${label}`;
  });

  socket.on('stream:snapshot', (data) => {
    if (currentMode !== 'receiver' || !data?.imageDataUrl) return;
    closePeerConnection();
    remoteVideo.hidden = true;
    remoteSnapshotImage.src = data.imageDataUrl;
    remoteSnapshotImage.hidden = false;
    waitingStreamOverlay.hidden = true;
    receiverLiveDot.hidden = false;
    btnToggleMute.disabled = true;
    receiverStatusText.textContent = `عرض صورة من الهاتف · ${data.fileName || 'لقطة سريعة'}`;
  });

  socket.on('stream:stopped', () => {
    if (currentMode !== 'receiver') return;
    closePeerConnection();
    remoteSnapshotImage.hidden = true;
    remoteVideo.hidden = false;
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

      const modeLabel = getStreamModeLabel(data.mode);
      receiverStatusText.textContent = data.fallbackReason
        ? `متصل · ${modeLabel} (وضع بديل)`
        : `متصل · ${modeLabel}`;

      if (data.fallbackReason) {
        receiverFallbackNote.textContent = `سبب التبديل: ${data.fallbackReason}`;
        receiverFallbackNote.hidden = false;
      } else {
        receiverFallbackNote.hidden = true;
      }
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
  btnFacingBack.addEventListener('click', () => updateCameraFacingUI('environment'));
  btnFacingFront.addEventListener('click', () => updateCameraFacingUI('user'));
  btnStartCameraShare.addEventListener('click', () =>
    startBroadcast(selectedCameraFacing === 'user' ? 'camera-front' : 'camera-back')
  );
  btnSwitchLiveCamera.addEventListener('click', () => switchLiveCamera());
  btnStopShare.addEventListener('click', () => stopLocalStream(true));

  btnSendSnapshot.addEventListener('click', () => {
    snapshotFileInput.value = '';
    snapshotFileInput.click();
  });

  snapshotFileInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    btnSendSnapshot.disabled = true;
    snapshotStatusText.textContent = 'جاري تجهيز الصورة وإرسالها للكمبيوتر...';
    senderStreamError.hidden = true;

    try {
      stopLocalStream(false);
      const imageDataUrl = await resizeImageToDataUrl(file);
      socket.emit(
        'stream:snapshot',
        { imageDataUrl, fileName: file.name },
        (res) => {
          btnSendSnapshot.disabled = false;
          if (!res || !res.ok) {
            snapshotStatusText.textContent = '';
            senderStreamErrorText.textContent = res?.error || 'تعذر إرسال الصورة.';
            senderStreamError.hidden = false;
            return;
          }
          snapshotStatusText.textContent = `تم عرض "${file.name}" على شاشة الكمبيوتر.`;
          senderStreamStateText.textContent = 'البث الحالي: عرض لقطة/صورة على الكمبيوتر';
        }
      );
    } catch (err) {
      btnSendSnapshot.disabled = false;
      snapshotStatusText.textContent = '';
      senderStreamErrorText.textContent = err?.message || 'تعذر معالجة الصورة المختارة.';
      senderStreamError.hidden = false;
    }
  });

  btnLeaveRoom.addEventListener('click', () => {
    stopLocalStream(true);
    socket.emit('room:leave');
    activeRoomCode = null;
    fallbackReasonMessage = '';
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
