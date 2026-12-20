# ניהול מלאי רכבים

אפליקציית ווב בעברית (RTL) לניהול מלאי רכבים. Node 22.13+, Express, SQLite (מובנה ב-Node). אין שלב build.

## הפעלה
```bash
npm install
npm start          # http://localhost:3000
npm test           # בדיקת עשן מלאה
```
בהפעלה הראשונה נוצרים 3 משתמשים (מנהל, משתמש 1, משתמש 2) והסיסמאות מודפסות **פעם אחת** בקונסול.
אימיילים: `ADMIN_EMAIL`, `USER1_EMAIL`, `USER2_EMAIL` (ברירת מחדל `admin@example.com` וכו'). את הסיסמאות והאימיילים אפשר להחליף במסך "משתמשים".

## התחברות עם Google
1. ב-[Google Cloud Console](https://console.cloud.google.com/apis/credentials) צרו OAuth Client מסוג Web application.
2. הוסיפו Authorized redirect URI: `${BASE_URL}/auth/google/callback`.
3. הריצו עם משתני סביבה:
```bash
GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=... BASE_URL=https://your.domain npm start
```
נכנסים רק משתמשים שהמנהל הוסיף מראש לפי אימייל (כך שלא כל בעל חשבון גוגל יכול להיכנס). כשמוגדר Google, מופיע כפתור כניסה במסך ההתחברות.

## תיעוד שינויים
כל פעולה נשמרת ב-`audit_log` עם המשתמש, הזמן, והערך הישן והחדש: יצירה, שינוי כל שדה (כולל סטטוס), פתיחה/טיפול בתקלה, הוספה/הסרה של תמונה. מוצג בכרטיס הרכב. בנוסף לכל רכב נשמר "נוצר ע"י" ו"עודכן לאחרונה ע"י".

## משתני סביבה
`PORT`, `BASE_URL`, `DATA_DIR` (ברירת מחדל `./data`: מסד הנתונים והתמונות), `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`.
**גיבוי:** מספיק להעתיק את תיקיית `DATA_DIR`.
