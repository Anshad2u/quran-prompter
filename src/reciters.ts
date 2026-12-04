// Reciters. Two groups in the picker:
// - Word-timed: Quran.com's recitations (its own word timings, "segments"); the preferred ones. Key = the Quran.com
//   recitation id as a string ("7").
// - More reciters: everyayah.com's per-ayah mp3 files (https://everyayah.com/data/<subfolder>/SSSAAA.mp3), listed
//   from https://everyayah.com/data/recitations.js (Hafs recitations only: translations and Warsh are left out, one
//   bitrate per reciter). They have no word timings: the app aligns each ayah with Tilawa on this device
//   (src/timing.ts), or estimates them, so the picker marks them "approximate timing". Key = "ea:<subfolder>".
export const EVERYAYAH: [subfolder: string, name: string][] = [
  ['Ibrahim_Akhdar_32kbps', 'Ibrahim Al-Akhdar'],
  ['Salaah_AbdulRahman_Bukhatir_128kbps', 'Salah Bukhatir'],
  ['Abdul_Basit_Mujawwad_128kbps', 'Abdul Basit (Mujawwad)'],
  ['Abdul_Basit_Murattal_64kbps', 'Abdul Basit (Murattal)'],
  ['AbdulSamad_64kbps_QuranExplorer.Com', 'AbdulSamad'],
  ['Abdullaah_3awwaad_Al-Juhaynee_128kbps', 'Abdullah Awad Al-Juhany'],
  ['Abdullah_Basfar_64kbps', 'Abdullah Basfar'],
  ['Abdullah_Matroud_128kbps', 'Abdullah Matroud'],
  ['Abdurrahmaan_As-Sudais_64kbps', 'Abdurrahman As-Sudais'],
  ['Abu_Bakr_Ash-Shaatree_128kbps', 'Abu Bakr Ash-Shatri'],
  ['Ahmed_Neana_128kbps', 'Ahmed Neana'],
  ['Ahmed_ibn_Ali_al-Ajamy_128kbps_ketaballah.net', 'Ahmed ibn Ali al-Ajamy'],
  ['Akram_AlAlaqimy_128kbps', 'Akram Al-Alaqimy'],
  ['Alafasy_128kbps', 'Mishari Alafasy'],
  ['Ali_Hajjaj_AlSuesy_128kbps', 'Ali Hajjaj Al-Suesy'],
  ['Ali_Jaber_64kbps', 'Ali Jaber'],
  ['Ayman_Sowaid_64kbps', 'Ayman Sowaid'],
  ['aziz_alili_128kbps', 'Aziz Alili'],
  ['Fares_Abbad_64kbps', 'Fares Abbad'],
  ['Ghamadi_40kbps', 'Saad Al-Ghamdi'],
  ['Hani_Rifai_64kbps', 'Hani Ar-Rifai'],
  ['Hudhaify_128kbps', 'Ali Al-Hudhaify'],
  ['Husary_128kbps', 'Mahmoud Khalil Al-Husary'],
  ['Husary_Muallim_128kbps', 'Al-Husary (Muallim)'],
  ['Husary_128kbps_Mujawwad', 'Al-Husary (Mujawwad)'],
  ['Karim_Mansoori_40kbps', 'Karim Mansoori'],
  ['khalefa_al_tunaiji_64kbps', 'Khalifa Al-Tunaiji'],
  ['Khaalid_Abdullaah_al-Qahtaanee_192kbps', 'Khalid Al-Qahtani'],
  ['MaherAlMuaiqly128kbps', 'Maher Al-Muaiqly'],
  ['mahmoud_ali_al_banna_32kbps', 'Mahmoud Ali Al-Banna'],
  ['Menshawi_32kbps', 'Al-Minshawi'],
  ['Minshawy_Mujawwad_64kbps', 'Al-Minshawi (Mujawwad)'],
  ['Minshawy_Murattal_128kbps', 'Al-Minshawi (Murattal)'],
  ['Mohammad_al_Tablaway_128kbps', 'Mohammad Al-Tablawi'],
  ['Muhammad_AbdulKareem_128kbps', 'Muhammad AbdulKareem'],
  ['Muhammad_Ayyoub_128kbps', 'Muhammad Ayyub'],
  ['Muhammad_Jibreel_128kbps', 'Muhammad Jibreel'],
  ['Muhsin_Al_Qasim_192kbps', 'Muhsin Al-Qasim'],
  ['Mustafa_Ismail_48kbps', 'Mustafa Ismail'],
  ['Nasser_Alqatami_128kbps', 'Nasser Al-Qatami'],
  ['Parhizgar_48kbps', 'Parhizgar'],
  ['Sahl_Yassin_128kbps', 'Sahl Yassin'],
  ['Salah_Al_Budair_128kbps', 'Salah Al-Budair'],
  ['Saood_ash-Shuraym_128kbps', 'Saud Ash-Shuraym'],
  ['Yaser_Salamah_128kbps', 'Yaser Salamah'],
  ['Yasser_Ad-Dussary_128kbps', 'Yasser Ad-Dossary'],
]
export const isEveryAyah = (key: string) => key.startsWith('ea:')
export const everyAyahUrl = (sub: string, surah: number, ayah: number) =>
  `https://everyayah.com/data/${sub}/${String(surah).padStart(3, '0')}${String(ayah).padStart(3, '0')}.mp3`
export function reciterName(key: string, quranCom: { id: number; name: string }[] = []) {
  if (isEveryAyah(key)) return EVERYAYAH.find((r) => `ea:${r[0]}` === key)?.[1] ?? key.slice(3).replace(/_/g, ' ')
  return quranCom.find((r) => String(r.id) === key)?.name ?? 'the reciter'
}
