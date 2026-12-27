# Request for exporting and importing all data

What the project owner said on 27 December 2026. It was spoken, and this is what speech recognition heard:

> อืมแล้วก็ทำระบบในการ Export ข้อมูลแล้วก็ Import ข้อมูลอย่างละเอียดด้วยแล้วกัน เผื่อสมมติว่า User เขาต้องการแบบโอเคพักการใช้งานระบบนี้ก่อนแล้วเขาก็ Export ข้อมูลแล้วก็ถึงวันหนึ่งเขาแล้วเขาก็อาจจะลบระบบเราทิ้งไปเลยก็ได้อะไรเงี้ยถึงวันหนึ่งเขาอยากกลับมาใช้เขาก็สามารถ Import ข้อมูลกลับมาใช้ได้

> [...] ฉันคิดว่าเรื่องของการ Export Import ข้อมูลอะไรเงี้ยมันก็คงต้องมีเรื่องของเวอร์ชันข้อมูลด้วยเพราะว่าระบบเรามันก็อัปเกรดไปเรื่อยๆเนาะฟอร์แมตในการเก็บข้อมูลหรืออะไรต่างๆมันก็จะเปลี่ยนแปลงไปด้วยเช่นเดียวกัน [...] เหมือนมีระบบกลางในการแบบมาจัดการ ข้อมูลแต่ละเวอร์ชันเพื่อให้มันคอมแพตกับช่วงเวลาที่มันเผื่อแบบว่าข้อมูลนั้นมันเก่าเกินแล้วก็ระบบเรามันค่อนข้างใหม่แล้วอะไรเงี้ยแต่ว่าพอถึงวันหนึ่งเขา import กลับมาใช้อะไรเงี้ย

In English: someone who stops using Vitthas for a while exports everything, may delete Vitthas completely, and one day imports the file and goes on. Because the way data is stored keeps changing, an export probably needs a version, and something central that makes old data fit a much newer Vitthas. A better solution is welcome.

[Export and import](../wiki/export-and-import.md) says how it works, and [ADR 0038](../wiki/decisions/0038-an-export-names-its-migrations.md) why.
