import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { WebView, WebViewMessageEvent } from 'react-native-webview';

const SERVER_URL_KEY = 'partybox_server_url_v1';
const DEFAULT_SERVER_URL = 'https://party-box-games.onrender.com';

function normalizeUrl(raw: string): string {
  const t = raw.trim().replace(/\/+$/, '');
  if (!t) return DEFAULT_SERVER_URL;
  if (/^https?:\/\//i.test(t)) return t;
  return `https://${t}`;
}

export default function App() {
  const [serverUrl, setServerUrl] = useState(DEFAULT_SERVER_URL);
  const [draftUrl, setDraftUrl] = useState(DEFAULT_SERVER_URL);
  const [status, setStatus] = useState<'waking' | 'ready' | 'error'>('waking');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const webRef = useRef<WebView | null>(null);

  const wakeAndLoad = useCallback(async (urlToCheck: string) => {
    const clean = normalizeUrl(urlToCheck);
    setStatus('waking');
    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 45000);
      const res = await fetch(`${clean}/health`, { signal: controller.signal });
      clearTimeout(t);
      if (res.ok) {
        setStatus('ready');
        setReloadKey((k) => k + 1);
      } else {
        setStatus('error');
      }
    } catch {
      setStatus('error');
    }
  }, []);

  useEffect(() => {
    AsyncStorage.getItem(SERVER_URL_KEY).then((saved) => {
      const url = saved ? normalizeUrl(saved) : DEFAULT_SERVER_URL;
      setServerUrl(url);
      setDraftUrl(url);
      wakeAndLoad(url);
    });
  }, [wakeAndLoad]);

  const handleWebMessage = async (event: WebViewMessageEvent) => {
    let msg: any;
    try {
      msg = JSON.parse(event.nativeEvent.data);
    } catch {
      return;
    }

    if (msg.type === 'haptic' && Platform.OS !== 'web') {
      if (msg.kind === 'success') {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      } else {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      }
    } else if (msg.type === 'share' && msg.message) {
      try {
        await Share.share({ message: String(msg.message) });
      } catch {}
    } else if (msg.type === 'copy' && msg.text) {
      await Clipboard.setStringAsync(String(msg.text));
    }
  };

  const applyServerUrl = () => {
    const clean = normalizeUrl(draftUrl);
    setServerUrl(clean);
    setDraftUrl(clean);
    AsyncStorage.setItem(SERVER_URL_KEY, clean).catch(() => {});
    setSettingsOpen(false);
    wakeAndLoad(clean);
  };

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
        <StatusBar style="light" />

        {status === 'ready' ? (
          <View style={{ flex: 1 }}>
            <WebView
              key={reloadKey}
              ref={webRef}
              source={{ uri: serverUrl }}
              style={styles.webview}
              javaScriptEnabled
              domStorageEnabled
              onMessage={handleWebMessage}
              onError={() => setStatus('error')}
              overScrollMode="never"
            />
            <Pressable
              style={styles.fabSettings}
              onPress={() => {
                setDraftUrl(serverUrl);
                setSettingsOpen(true);
              }}
            >
              <Text style={styles.fabText}>⚙️</Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.centerBox}>
            <View style={styles.logoCircle}>
              <Text style={styles.logoEmoji}>🎭</Text>
            </View>
            <Text style={styles.title}>PartyBox</Text>
            <Text style={styles.subtitle}>
              라이어 · 스파이폴 · 인사이더 · 원나잇 웨어울프 · 아발론
            </Text>

            {status === 'waking' ? (
              <View style={styles.loadingCard}>
                <ActivityIndicator size="large" color="#c4b5fd" />
                <Text style={styles.loadingTitle}>파티 서버 깨우는 중...</Text>
                <Text style={styles.loadingSub}>
                  오랜만에 접속할 때는 무료 클라우드 서버가 깨어나는 데 15~30초 정도 걸릴 수 있어요.
                </Text>
              </View>
            ) : (
              <View style={styles.loadingCard}>
                <Text style={[styles.loadingTitle, { color: '#fca5a5' }]}>서버에 연결할 수 없습니다</Text>
                <Text style={styles.loadingSub}>
                  현재 주소: {serverUrl}{'\n'}
                  Render 배포가 완료되었는지 또는 인터넷 연결을 확인해주세요.
                </Text>
                <Pressable style={styles.primaryBtn} onPress={() => wakeAndLoad(serverUrl)}>
                  <Text style={styles.primaryBtnText}>🔄 다시 연결</Text>
                </Pressable>
                <Pressable
                  style={[styles.secondaryBtn, { marginTop: 8 }]}
                  onPress={() => {
                    setDraftUrl(serverUrl);
                    setSettingsOpen(true);
                  }}
                >
                  <Text style={styles.secondaryBtnText}>⚙️ 서버 주소 변경</Text>
                </Pressable>
              </View>
            )}
          </View>
        )}

        <Modal
          visible={settingsOpen}
          transparent
          animationType="fade"
          onRequestClose={() => setSettingsOpen(false)}
        >
          <View style={styles.modalBackdrop}>
            <View style={styles.modalSheet}>
              <Text style={styles.modalTitle}>⚙️ PartyBox 서버 주소</Text>
              <Text style={styles.modalSub}>
                Render 배포 주소(https://...) 또는 로컬 테스트 주소를 입력하세요.
              </Text>
              <TextInput
                style={styles.input}
                value={draftUrl}
                onChangeText={setDraftUrl}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                placeholder={DEFAULT_SERVER_URL}
                placeholderTextColor="#7b739e"
              />
              <View style={styles.btnRow}>
                <Pressable style={[styles.secondaryBtn, { flex: 1 }]} onPress={() => setSettingsOpen(false)}>
                  <Text style={styles.secondaryBtnText}>취소</Text>
                </Pressable>
                <Pressable style={[styles.primaryBtn, { flex: 1 }]} onPress={applyServerUrl}>
                  <Text style={styles.primaryBtnText}>저장 & 연결</Text>
                </Pressable>
              </View>
            </View>
          </View>
        </Modal>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#0f0c1a' },
  webview: { flex: 1, backgroundColor: '#0f0c1a' },
  fabSettings: {
    position: 'absolute',
    right: 12,
    bottom: 12,
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(24, 19, 41, 0.85)',
    borderWidth: 1,
    borderColor: 'rgba(167, 139, 250, 0.45)',
    alignItems: 'center',
    justifyContent: 'center'
  },
  fabText: { fontSize: 17 },
  centerBox: {
    flex: 1,
    paddingHorizontal: 22,
    alignItems: 'center',
    justifyContent: 'center'
  },
  logoCircle: {
    width: 82,
    height: 82,
    borderRadius: 26,
    backgroundColor: 'rgba(167, 139, 250, 0.2)',
    borderWidth: 1.5,
    borderColor: 'rgba(167, 139, 250, 0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14
  },
  logoEmoji: { fontSize: 40 },
  title: { color: '#f5f3ff', fontSize: 30, fontWeight: '900' },
  subtitle: {
    marginTop: 6,
    color: '#b5aed4',
    fontSize: 13,
    textAlign: 'center',
    marginBottom: 24
  },
  loadingCard: {
    width: '100%',
    backgroundColor: '#181329',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: 'rgba(167, 139, 250, 0.3)',
    padding: 20,
    alignItems: 'center'
  },
  loadingTitle: {
    marginTop: 12,
    color: '#f5f3ff',
    fontSize: 16,
    fontWeight: '800'
  },
  loadingSub: {
    marginTop: 8,
    color: '#b5aed4',
    fontSize: 13,
    lineHeight: 20,
    textAlign: 'center',
    marginBottom: 14
  },
  primaryBtn: {
    width: '100%',
    minHeight: 46,
    borderRadius: 13,
    backgroundColor: '#a78bfa',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14
  },
  primaryBtnText: { color: '#120926', fontSize: 14.5, fontWeight: '900' },
  secondaryBtn: {
    width: '100%',
    minHeight: 46,
    borderRadius: 13,
    backgroundColor: '#221b3a',
    borderWidth: 1,
    borderColor: 'rgba(167, 139, 250, 0.3)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14
  },
  secondaryBtnText: { color: '#f5f3ff', fontSize: 14, fontWeight: '700' },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(6, 4, 14, 0.84)',
    justifyContent: 'center',
    padding: 18
  },
  modalSheet: {
    backgroundColor: '#181329',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: 'rgba(167, 139, 250, 0.5)',
    padding: 18
  },
  modalTitle: { color: '#c4b5fd', fontSize: 16.5, fontWeight: '900', marginBottom: 6 },
  modalSub: { color: '#b5aed4', fontSize: 12.5, lineHeight: 18, marginBottom: 12 },
  input: {
    minHeight: 46,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(167, 139, 250, 0.35)',
    backgroundColor: 'rgba(0,0,0,0.34)',
    paddingHorizontal: 12,
    color: '#f5f3ff',
    fontSize: 14,
    fontWeight: '700',
    marginBottom: 14
  },
  btnRow: { flexDirection: 'row', gap: 10 }
});
