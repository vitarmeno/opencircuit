// 색상군 → 음. 음이름은 스크랴빈의 색-음 대응(색상환 순서 = 5도 순환)이라
// 일곱 색이 모두 울리면 C 리디안(= G 장조) 음계 전체가 한 화음이 된다.
// 생성 요청 음역은 색상군의 평균 밝기를 따른다(어두우면 낮게, 밝으면 높게).
// 순서는 assets/families.png 의 색상군 번호와 같다.
const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);

export const VOICES = [
  { id: "red", pitch: "C5", midi: 72, timbre: "bowed crotales and a soft glass harmonica, pure and luminous" },
  { id: "orange", pitch: "G2", midi: 43, timbre: "a low bowed cello, warm, felted and close" },
  { id: "yellow", pitch: "D4", midi: 62, timbre: "a bowed vibraphone bar, thin shimmering metallic sine" },
  { id: "green", pitch: "A3", midi: 57, timbre: "a soft reed organ (harmonium), gentle breathy bellows" },
  { id: "cyan", pitch: "E3", midi: 52, timbre: "a smooth warm analog sine-wave synthesizer pad, glassy and soft" },
  { id: "blue", pitch: "B2", midi: 47, timbre: "a deep soft pipe organ flue stop, dark and round" },
  { id: "violet", pitch: "F#3", midi: 54, timbre: "a breathy bass clarinet long tone, dusky and velvety" },
].map((v) => ({ ...v, hz: hz(v.midi) }));

// 일곱 색이 모두 켜졌을 때 한 번 흐르는 선율. 화음과 같은 음 모음(G 장조 = C 리디안) 위에 놓인다.
export const MELODY_SCALE = [7, 9, 11, 0, 2, 4, 6];
export const MELODY = {
  id: "melody",
  prompt: [
    "A single slow, lyrical solo melody played on a celesta, in G major (Ionian) using only the seven notes G A B C D E F# — C natural, never C sharp, no modulation.",
    "One melodic line only: no accompaniment, no chords, no bass, no drums, no vocals.",
    "Sparse, contemplative phrases with silence between them, rubato around 60 BPM, ending on a long held G.",
    "Dry close-miked recording, no reverb.",
  ].join(" "),
};
