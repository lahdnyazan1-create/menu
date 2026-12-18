import os

# اسم الملف الذي سيتم حفظ النتيجة فيه
OUTPUT_FILE = "project_context.txt"

# مجلدات يتم تجاهلها تلقائياً
IGNORE_DIRS = {
    'venv', '.venv', 'env', 'node_modules', '.git', 
    '.next', '__pycache__', 'dist', 'build', '.firebase', '.idea', '.vscode'
}

# ملفات يتم تجاهلها تلقائياً
IGNORE_FILES = {
    OUTPUT_FILE, 'package-lock.json', 'yarn.lock', 
    'pnpm-lock.yaml', '.DS_Store'
}

# امتدادات ملفات ثنائية/غير نصية يتم تجاهلها
IGNORE_EXTENSIONS = {
    '.png', '.jpg', '.jpeg', '.gif', '.ico', '.svg', 
    '.pdf', '.zip', '.tar', '.gz', '.7z', '.exe', 
    '.pyc', '.sqlite3', '.db', '.ttf', '.woff', '.woff2'
}

def should_ignore_file(file_name):
    if file_name in IGNORE_FILES:
        return True
    _, ext = os.path.splitext(file_name)
    if ext.lower() in IGNORE_EXTENSIONS:
        return True
    return False

def generate_context_file(root_dir="."):
    written_count = 0
    
    with open(OUTPUT_FILE, "w", encoding="utf-8") as out_file:
        for current_root, dirs, files in os.walk(root_dir):
            # استبعاد المجلدات المحددة من البحث
            dirs[:] = [d for d in dirs if d not in IGNORE_DIRS]
            
            for file_name in files:
                if should_ignore_file(file_name):
                    continue
                
                file_path = os.path.join(current_root, file_name)
                # تنظيف مسار الملف ليكون نسبياً ومفهوماً
                relative_path = os.path.relpath(file_path, root_dir)
                
                try:
                    with open(file_path, "r", encoding="utf-8", errors="ignore") as f:
                        content = f.read()
                    
                    # كتابة ترويسة واضحة لمسار واسم الملف
                    out_file.write("=" * 80 + "\n")
                    out_file.write(f"FILE PATH: {relative_path}\n")
                    out_file.write("=" * 80 + "\n\n")
                    out_file.write(content)
                    out_file.write("\n\n")
                    
                    written_count += 1
                    print(f"[+] تم تضمين: {relative_path}")
                except Exception as e:
                    print(f"[-] تعذر قراءة الملف {relative_path}: {e}")

    print("\n" + "=" * 40)
    print(f"اكتملت العملية! تم دمج {written_count} ملف في الملف النصي: {OUTPUT_FILE}")

if __name__ == "__main__":
    generate_context_file()
