import {
  AudioSession,
  LiveKitRoom,
  VideoTrack,
  isTrackReference,
  useLocalParticipant,
  useParticipants,
  useRoomContext,
  useTracks,
} from "@livekit/react-native";
import { router, useLocalSearchParams } from "expo-router";
import { RoomEvent, Track } from "livekit-client";
import {
  Mic,
  MicOff,
  PhoneOff,
  Video as VideoIcon,
  VideoOff,
} from "lucide-react-native";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { colors, radius } from "@/constants/theme";
import { leaveQueue } from "@/lib/queue";

export default function CallScreen() {
  const params = useLocalSearchParams<{
    url?: string;
    token?: string;
    room?: string;
    partner?: string;
  }>();
  const insets = useSafeAreaInsets();

  const url = typeof params.url === "string" ? params.url : "";
  const token = typeof params.token === "string" ? params.token : "";
  const partner =
    typeof params.partner === "string" && params.partner.trim()
      ? params.partner
      : "Someone";

  const endedRef = useRef(false);

  const end = useCallback(() => {
    if (endedRef.current) return;
    endedRef.current = true;
    void leaveQueue().catch(() => {});
    if (router.canGoBack()) router.back();
    else router.replace("/(tabs)/meet");
  }, []);

  useEffect(() => {
    AudioSession.startAudioSession().catch(() => {});
    return () => {
      AudioSession.stopAudioSession().catch(() => {});
    };
  }, []);

  if (!url || !token) {
    return (
      <View style={[styles.fallback, { paddingTop: insets.top + 24 }]}>
        <Text style={styles.fallbackTitle}>Couldn&apos;t start the call</Text>
        <Text style={styles.fallbackText}>
          The call details are missing. Go back and try matching again.
        </Text>
        <Pressable
          onPress={end}
          style={({ pressed }) => [
            styles.fallbackButton,
            pressed && styles.pressed,
          ]}
        >
          <Text style={styles.fallbackButtonText}>Back to Meet</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <LiveKitRoom
      serverUrl={url}
      token={token}
      connect
      audio
      video
      options={{ adaptiveStream: { pixelDensity: "screen" } }}
      onDisconnected={end}
      onError={end}
    >
      <RoomView
        partner={partner}
        onEnd={end}
        topInset={insets.top}
        bottomInset={insets.bottom}
      />
    </LiveKitRoom>
  );
}

function RoomView({
  partner,
  onEnd,
  topInset,
  bottomInset,
}: {
  partner: string;
  onEnd: () => void;
  topInset: number;
  bottomInset: number;
}) {
  const room = useRoomContext();
  const participants = useParticipants();
  const {
    localParticipant,
    isMicrophoneEnabled,
    isCameraEnabled,
  } = useLocalParticipant();
  const tracks = useTracks([Track.Source.Camera]);

  const [timedOut, setTimedOut] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);

  const hasRemote = participants.some((participant) => !participant.isLocal);
  const localTrack = tracks.find((track) => track.participant.isLocal);
  const remoteTrack = tracks.find((track) => !track.participant.isLocal);

  // If the other person hangs up, end the call for us too.
  const onEndRef = useRef(onEnd);
  useEffect(() => {
    onEndRef.current = onEnd;
  }, [onEnd]);

  useEffect(() => {
    const handle = () => onEndRef.current();
    room.on(RoomEvent.ParticipantDisconnected, handle);
    return () => {
      room.off(RoomEvent.ParticipantDisconnected, handle);
    };
  }, [room]);

  // Give the match a little time to actually join before warning.
  useEffect(() => {
    if (hasRemote) return;
    const timer = setTimeout(() => setTimedOut(true), 30_000);
    return () => clearTimeout(timer);
  }, [hasRemote]);

  const showTimedOut = timedOut && !hasRemote;

  async function toggleMic() {
    try {
      setMediaError(null);
      await localParticipant.setMicrophoneEnabled(!isMicrophoneEnabled);
    } catch {
      setMediaError("Couldn't change your microphone. Check permissions.");
    }
  }

  async function toggleCamera() {
    try {
      setMediaError(null);
      await localParticipant.setCameraEnabled(!isCameraEnabled);
    } catch {
      setMediaError("Couldn't change your camera. Check permissions.");
    }
  }

  return (
    <View style={styles.root}>
      {isTrackReference(remoteTrack) ? (
        <VideoTrack trackRef={remoteTrack} style={styles.remoteVideo} />
      ) : (
        <View style={styles.remotePlaceholder}>
          {showTimedOut ? (
            <>
              <Text style={styles.placeholderTitle}>No one joined</Text>
              <Text style={styles.placeholderText}>
                They may have left the queue. End and try again to meet someone
                new.
              </Text>
            </>
          ) : (
            <>
              <ActivityIndicator color="#FFFFFF" />
              <Text style={styles.placeholderTitle}>
                Connecting to {partner}…
              </Text>
              <Text style={styles.placeholderText}>
                This can take a few seconds.
              </Text>
            </>
          )}
        </View>
      )}

      <View style={[styles.topBar, { paddingTop: topInset + 10 }]}>
        <View style={styles.namePill}>
          <View style={styles.liveDot} />
          <Text style={styles.nameText}>{partner}</Text>
        </View>
        <Text style={styles.subtle}>Random call</Text>
      </View>

      {isTrackReference(localTrack) && (
        <View
          style={[
            styles.localWrap,
            { top: topInset + 64, right: 16 },
          ]}
        >
          <VideoTrack trackRef={localTrack} style={styles.localVideo} />
          <Text style={styles.localLabel}>You</Text>
        </View>
      )}

      {mediaError ? (
        <View style={[styles.mediaError, { bottom: bottomInset + 150 }]}>
          <Text style={styles.mediaErrorText}>{mediaError}</Text>
        </View>
      ) : null}

      <View style={[styles.controls, { paddingBottom: bottomInset + 24 }]}>
        <ControlButton
          active={isMicrophoneEnabled}
          onPress={toggleMic}
          label={isMicrophoneEnabled ? "Mute" : "Unmute"}
          icon={
            isMicrophoneEnabled ? (
              <Mic size={22} color={colors.text} />
            ) : (
              <MicOff size={22} color={colors.text} />
            )
          }
        />
        <ControlButton
          active={isCameraEnabled}
          onPress={toggleCamera}
          label={isCameraEnabled ? "Camera off" : "Camera on"}
          icon={
            isCameraEnabled ? (
              <VideoIcon size={22} color={colors.text} />
            ) : (
              <VideoOff size={22} color={colors.text} />
            )
          }
        />
        <Pressable
          onPress={onEnd}
          accessibilityRole="button"
          accessibilityLabel="End call"
          style={({ pressed }) => [
            styles.endButton,
            pressed && styles.pressed,
          ]}
        >
          <PhoneOff size={24} color="#FFFFFF" />
        </Pressable>
      </View>
    </View>
  );
}

function ControlButton({
  icon,
  label,
  active,
  onPress,
}: {
  icon: ReactNode;
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [
        styles.controlButton,
        !active && styles.controlButtonOff,
        pressed && styles.pressed,
      ]}
    >
      {icon}
      <Text style={styles.controlLabel}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: "#0D0B12",
  },
  remoteVideo: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  remotePlaceholder: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingHorizontal: 36,
    backgroundColor: "#17131F",
  },
  placeholderTitle: {
    marginTop: 8,
    fontSize: 20,
    fontWeight: "800",
    color: "#FFFFFF",
    textAlign: "center",
  },
  placeholderText: {
    fontSize: 15,
    lineHeight: 21,
    color: "rgba(255,255,255,0.7)",
    textAlign: "center",
  },
  topBar: {
    position: "absolute",
    left: 16,
    right: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  namePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: radius.pill,
    backgroundColor: "rgba(0,0,0,0.45)",
  },
  liveDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: "#4ADE80",
  },
  nameText: {
    fontSize: 15,
    fontWeight: "700",
    color: "#FFFFFF",
  },
  subtle: {
    fontSize: 13,
    fontWeight: "600",
    color: "rgba(255,255,255,0.65)",
  },
  localWrap: {
    position: "absolute",
    width: 104,
    height: 148,
    borderRadius: 18,
    overflow: "hidden",
    backgroundColor: "#221C2C",
    borderWidth: 2,
    borderColor: "rgba(255,255,255,0.5)",
  },
  localVideo: {
    flex: 1,
  },
  localLabel: {
    position: "absolute",
    left: 8,
    bottom: 6,
    fontSize: 12,
    fontWeight: "700",
    color: "#FFFFFF",
  },
  mediaError: {
    position: "absolute",
    left: 20,
    right: 20,
    padding: 12,
    borderRadius: 14,
    backgroundColor: "rgba(0,0,0,0.6)",
  },
  mediaErrorText: {
    fontSize: 13,
    color: "#FFFFFF",
    textAlign: "center",
  },
  controls: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "center",
    gap: 18,
    paddingTop: 18,
    backgroundColor: "rgba(0,0,0,0.35)",
  },
  controlButton: {
    width: 64,
    height: 64,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 32,
    backgroundColor: "rgba(255,255,255,0.92)",
  },
  controlButtonOff: {
    backgroundColor: "rgba(255,255,255,0.35)",
  },
  controlLabel: {
    position: "absolute",
    bottom: -18,
    fontSize: 11,
    fontWeight: "600",
    color: "rgba(255,255,255,0.8)",
  },
  endButton: {
    width: 72,
    height: 72,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 36,
    backgroundColor: "#E5484D",
  },
  pressed: {
    opacity: 0.82,
  },
  fallback: {
    flex: 1,
    paddingHorizontal: 28,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.background,
  },
  fallbackTitle: {
    fontSize: 24,
    fontWeight: "800",
    color: colors.text,
    textAlign: "center",
  },
  fallbackText: {
    marginTop: 10,
    fontSize: 16,
    lineHeight: 22,
    color: colors.textMuted,
    textAlign: "center",
  },
  fallbackButton: {
    height: 54,
    marginTop: 24,
    paddingHorizontal: 28,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.pill,
    backgroundColor: colors.primary,
  },
  fallbackButtonText: {
    fontSize: 16,
    fontWeight: "700",
    color: colors.onPrimary,
  },
});
