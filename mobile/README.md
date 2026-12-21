# אפליקציית אנדרואיד (APK)

עטיפת Capacitor שטוענת את האתר החי (`capacitor.config.json` > `server.url`). שינויי קוד באתר מגיעים לנייד **אוטומטית** בלי APK חדש. כפתור "בדוק עדכונים" בתפריט הצד מרענן לגרסה החדשה, ונקודה אדומה מסמנת שיש עדכון.
APK חדש נדרש רק אם משנים משהו בתיקייה הזו (אייקון, הרשאות, כתובת האתר).

## הורדה והתקנה
כל דחיפה ל-`main` שנוגעת ב-`mobile/` בונה APK (GitHub Actions) ומפרסמת אותו ב-Releases:
https://github.com/leheshbonot/ERP/releases/latest/download/vehicle-inventory.apk
בנייד: פותחים את הקישור, מורידים, ומאשרים "התקנה ממקורות לא ידועים" פעם אחת.

## עדכון גרסת ה-APK
1. מעלים את `version` ב-`capacitor.config.json` (`appendUserAgent`: `CarInventoryApp/x.y.z`) ובדף `android/app/build.gradle` (`versionName`).
2. מגדירים באתר (Vercel) את `APK_LATEST_VERSION` לאותה גרסה. מי שמותקן אצלו גרסה ישנה יקבל נקודה אדומה והצעה להוריד.

## חתימה
`debug.keystore` הוא מפתח דיבאג סטנדרטי (סיסמה `android`) והוא **לא סוד**: כל מי שיש לו גישה לריפו יכול לחתום APK שיותקן מעל האפליקציה. זה בסדר לשימוש פנימי. להפצה רחבה יש להחליף למפתח פרטי שנשמר ב-GitHub Secrets.

## בנייה מקומית
דורשת Android SDK ו-JDK 21: `npm ci && npx cap sync android && cd android && ./gradlew assembleDebug`
