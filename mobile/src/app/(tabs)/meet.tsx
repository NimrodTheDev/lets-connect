import { router, useFocusEffect } from "expo-router";
import { ShieldCheck, Users, Video } from "lucide-react-native";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { Screen } from "@/components/Screen";
import { colors, radius } from "@/constants/theme";
import { ApiError } from "@/lib/api";
import { getQueueStatus, joinQueue, leaveQueue } from "@/lib/queue";
import { useSettings } from "@/lib/settings";

type Phase = "idle" | "searching" | "matched";

export default function MeetScreen() {
  const { profile } = useSettings();
  const [phase, setPhase] = useState<Phase>("idle");
  const [position, setPosition] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const busyRef = useRef(false);
  const phaseRef = useRef<Phase>("idle");

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const openCall = useCallback((match: {
    url: string;
    token: string;
    room: string;
    partner: string;
  }) => {
    stopPolling();
    setPhase("matched");
    router.push({
      pathname: "/call",
      params: {
        url: match.url,
        token: match.token,
        room: match.room,
        partner: match.partner,
      },
    });
  }, [stopPolling]);

  const startPolling = useCallback(() => {
    stopPolling();
    pollRef.current = setInterval(async () => {
      try {
        const state = await getQueueStatus();
        if (state.status === "matched") {
          openCall(state);
        } else if (state.status === "waiting") {
          setPosition(state.position);
        } else {
          // The server no longer has us (restart, stale queue) — start over.
          stopPolling();
          setPhase("idle");
          setError("You left the queue. Tap start to try again.");
        }
      } catch {
        // Transient network blips: keep polling until we hear back.
      }
    }, 1200);
  }, [openCall, stopPolling]);

  async function startCall() {
    if (busyRef.current) return;
    busyRef.current = true;
    setError(null);
    setPosition(null);
    setPhase("searching");

    try {
      const state = await joinQueue();
      if (state.status === "matched") {
        openCall(state);
        return;
      }
      if (state.status === "waiting") setPosition(state.position);
      startPolling();
    } catch (e) {
      stopPolling();
      setPhase("idle");
      setError(
        e instanceof ApiError ? e.message : "Couldn't start a call. Try again.",
      );
    } finally {
      busyRef.current = false;
    }
  }

  async function cancel() {
    stopPolling();
    setPhase("idle");
    setPosition(null);
    try {
      await leaveQueue();
    } catch {
      // Leaving is best-effort; the queue also expires stale entries.
    }
  }

  useFocusEffect(
    useCallback(() => {
      // Returning from a call (or a tab switch) starts from a clean slate.
      setPhase("idle");
      setPosition(null);
      setError(null);
      return () => {
        stopPolling();
        if (phaseRef.current === "searching") {
          void leaveQueue().catch(() => {});
        }
      };
    }, [stopPolling]),
  );

  const searching = phase === "searching" || phase === "matched";

  return (
    <Screen style={styles.screen}>
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.header}>
          <Text style={styles.pageTitle}>Meet</Text>
          <View style={styles.liveBadge}>
            <View style={styles.liveDot} />
            <Text style={styles.liveBadgeText}>1:1</Text>
          </View>
        </View>

        <View style={styles.hero}>
          <View style={styles.heroIcon}>
            <Video size={30} color={colors.primary} />
          </View>
          <Text style={styles.heroTitle}>Talk to someone new</Text>
          <Text style={styles.heroText}>
            {profile.username
              ? `Hey ${profile.username}, tap start and we'll pair you with a random person for a quick video call.`
              : "Tap start and we'll pair you with a random person for a quick video call."}
          </Text>

          {searching ? (
            <View style={styles.searching}>
              <View style={styles.spinnerRow}>
                <ActivityIndicator color={colors.primary} />
                <Text style={styles.searchingTitle}>
                  {phase === "matched"
                    ? "You're matched! Connecting…"
                    : "Looking for someone…"}
                </Text>
              </View>
              {phase === "searching" && (
                <Text style={styles.searchingText}>
                  {position
                    ? `You're #${position} in the queue. Hang tight — it usually takes a moment.`
                    : "Hang tight — it usually takes a moment."}
                </Text>
              )}
              {phase === "searching" && (
                <Pressable
                  onPress={cancel}
                  style={({ pressed }) => [
                    styles.cancelButton,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={styles.cancelButtonText}>Cancel</Text>
                </Pressable>
              )}
            </View>
          ) : (
            <Pressable
              onPress={startCall}
              style={({ pressed }) => [
                styles.primaryButton,
                pressed && styles.pressed,
              ]}
            >
              <Video size={20} color={colors.onPrimary} />
              <Text style={styles.primaryButtonText}>Start a call</Text>
            </Pressable>
          )}

          {error ? <Text style={styles.error}>{error}</Text> : null}
        </View>

        <View style={styles.infoCard}>
          <View style={styles.infoRow}>
            <Users size={18} color={colors.text} />
            <View style={styles.infoTextWrap}>
              <Text style={styles.infoTitle}>Random 1-on-1</Text>
              <Text style={styles.infoText}>
                You&apos;re matched with the next person in the queue. Skip by
                ending the call and starting again.
              </Text>
            </View>
          </View>
          <View style={styles.divider} />
          <View style={styles.infoRow}>
            <ShieldCheck size={18} color={colors.text} />
            <View style={styles.infoTextWrap}>
              <Text style={styles.infoTitle}>You&apos;re in control</Text>
              <Text style={styles.infoText}>
                Camera and mic only turn on when you join a call. End at any
                time.
              </Text>
            </View>
          </View>
        </View>

        <Text style={styles.footnote}>
          Be kind. Calls are with real people, and everyone can leave whenever
          they want.
        </Text>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  screen: {
    backgroundColor: colors.background,
  },
  content: {
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 32,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 18,
  },
  pageTitle: {
    fontSize: 30,
    fontWeight: "800",
    color: colors.text,
  },
  liveBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  liveDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.success,
  },
  liveBadgeText: {
    fontSize: 13,
    fontWeight: "700",
    color: colors.text,
  },
  hero: {
    padding: 22,
    borderRadius: 28,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  heroIcon: {
    width: 64,
    height: 64,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 16,
    borderRadius: 32,
    backgroundColor: colors.primarySoft,
  },
  heroTitle: {
    fontSize: 26,
    lineHeight: 32,
    fontWeight: "800",
    color: colors.text,
  },
  heroText: {
    marginTop: 8,
    fontSize: 16,
    lineHeight: 22,
    color: colors.textMuted,
  },
  primaryButton: {
    flexDirection: "row",
    gap: 10,
    height: 56,
    marginTop: 22,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.pill,
    backgroundColor: colors.primary,
  },
  primaryButtonText: {
    fontSize: 17,
    fontWeight: "700",
    color: colors.onPrimary,
  },
  pressed: {
    opacity: 0.82,
  },
  searching: {
    marginTop: 22,
    padding: 16,
    borderRadius: 20,
    backgroundColor: colors.segmentBg,
  },
  spinnerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  searchingTitle: {
    fontSize: 16,
    fontWeight: "700",
    color: colors.text,
  },
  searchingText: {
    marginTop: 8,
    fontSize: 14,
    lineHeight: 20,
    color: colors.textMuted,
  },
  cancelButton: {
    height: 46,
    marginTop: 14,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  cancelButtonText: {
    fontSize: 15,
    fontWeight: "700",
    color: colors.text,
  },
  error: {
    marginTop: 14,
    fontSize: 14,
    lineHeight: 20,
    color: colors.primary,
  },
  infoCard: {
    marginTop: 18,
    padding: 18,
    borderRadius: 24,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  infoRow: {
    flexDirection: "row",
    gap: 12,
  },
  infoTextWrap: {
    flex: 1,
  },
  infoTitle: {
    fontSize: 15,
    fontWeight: "700",
    color: colors.text,
  },
  infoText: {
    marginTop: 4,
    fontSize: 14,
    lineHeight: 20,
    color: colors.textMuted,
  },
  divider: {
    height: 1,
    marginVertical: 16,
    backgroundColor: colors.border,
  },
  footnote: {
    marginTop: 18,
    textAlign: "center",
    fontSize: 13,
    lineHeight: 19,
    color: colors.textMuted,
  },
});
