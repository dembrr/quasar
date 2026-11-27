//! Распознавание секретов в скопированном тексте: пароли, API-ключи, токены, номера карт.
//! Возвращает короткую подпись («пароль», «токен GitHub»…) или None.
//! Правила намеренно осторожные: лучше пропустить слабый пароль, чем прятать обычный текст.

fn all(s: &str, f: impl Fn(char) -> bool) -> bool {
    !s.is_empty() && s.chars().all(f)
}
fn word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '-'
}

/// Менеджеры паролей. «Пароли» от Apple не помечают скопированное как секрет,
/// поэтому всё, что пришло из них, считаем паролем по имени приложения
const VAULTS: [&str; 16] = [
    "Passwords", "Пароли", "Keychain Access", "Связка ключей", "1Password", "1Password 7", "Bitwarden",
    "KeePassXC", "KeePassium", "Dashlane", "Enpass", "NordPass", "Proton Pass", "LastPass", "Strongbox", "MacPass",
];

pub fn from_vault(app: &str) -> bool {
    VAULTS.iter().any(|v| v.eq_ignore_ascii_case(app))
}

pub fn detect(text: &str) -> Option<&'static str> {
    let t = text.trim();
    if t.contains("-----BEGIN") && t.contains("PRIVATE KEY-----") {
        return Some("приватный ключ");
    }
    if let Some(card) = card(t) {
        return Some(card);
    }
    // дальше — только одно «слово» без пробелов и переносов
    if t.is_empty() || t.len() > 512 || t.chars().any(char::is_whitespace) {
        return None;
    }
    let pre = |p: &str, min: usize| t.starts_with(p) && t.len() >= p.len() + min && all(&t[p.len()..], word);
    if pre("sk-ant-", 20) {
        return Some("ключ Anthropic");
    }
    if pre("sk-proj-", 20) || pre("sk-", 30) {
        return Some("ключ OpenAI");
    }
    if ["ghp_", "gho_", "ghu_", "ghs_", "ghr_", "github_pat_"].iter().any(|p| pre(p, 30)) {
        return Some("токен GitHub");
    }
    if ["xoxb-", "xoxp-", "xoxa-", "xoxr-", "xoxs-"].iter().any(|p| pre(p, 10)) {
        return Some("токен Slack");
    }
    if t.len() == 20 && t.starts_with("AKIA") && all(&t[4..], |c| c.is_ascii_uppercase() || c.is_ascii_digit()) {
        return Some("ключ AWS");
    }
    if t.len() == 39 && pre("AIza", 35) {
        return Some("ключ Google");
    }
    if t.starts_with("eyJ") {
        let parts: Vec<&str> = t.split('.').collect();
        if parts.len() == 3 && parts.iter().all(|p| p.len() >= 8 && all(p, word)) {
            return Some("JWT-токен");
        }
    }
    password(t)
}

/// 13–19 цифр (можно с пробелами или дефисами): верная контрольная сумма Луна
/// или 15–16 цифр с префиксом настоящей платёжной системы
fn card(t: &str) -> Option<&'static str> {
    if !all(t, |c| c.is_ascii_digit() || c == ' ' || c == '-') {
        return None;
    }
    let digits: Vec<u32> = t.chars().filter_map(|c| c.to_digit(10)).collect();
    if !(13..=19).contains(&digits.len()) {
        return None;
    }
    let sum: u32 = digits
        .iter()
        .rev()
        .enumerate()
        .map(|(i, &d)| if i % 2 == 1 { let x = d * 2; if x > 9 { x - 9 } else { x } } else { d })
        .sum();
    let n = digits.len();
    let pre = |p: &str| digits.iter().map(|d| char::from_digit(*d, 10).unwrap()).collect::<String>().starts_with(p);
    let p2 = digits[0] * 10 + digits[1];
    let p4 = p2 * 100 + digits[2] * 10 + digits[3];
    let network = (n == 16 && (
        (2200..=2204).contains(&p4)          // Мир
        || digits[0] == 4                     // Visa
        || (51..=55).contains(&p2) || (2221..=2720).contains(&p4) // Mastercard
        || p2 == 62 || p2 == 35 || pre("6011") || p2 == 65)) // UnionPay, JCB, Discover
        || (n == 15 && (p2 == 34 || p2 == 37)); // Amex
    (sum % 10 == 0 || network).then_some("номер карты")
}

fn password(t: &str) -> Option<&'static str> {
    let n = t.chars().count();
    if !(8..=64).contains(&n) || !t.is_ascii() {
        return None;
    }
    // ссылки, пути, почта, адреса — не пароли
    if t.contains("://") || t.starts_with('/') || t.starts_with('~') || t.starts_with("www.") {
        return None;
    }
    if let Some((user, host)) = t.split_once('@') {
        if !user.is_empty() && host.contains('.') && all(host, |c| c.is_ascii_alphanumeric() || c == '.' || c == '-') {
            return None;
        }
    }
    let lower = t.chars().any(|c| c.is_ascii_lowercase());
    let upper = t.chars().any(|c| c.is_ascii_uppercase());
    let digit = t.chars().filter(|c| c.is_ascii_digit()).count();
    // «сильные» символы: _ - . часто бывают в именах файлов и переменных — их не считаем
    let symbol = t.chars().any(|c| c.is_ascii_punctuation() && !matches!(c, '_' | '-' | '.'));
    let classes = [lower, upper, digit > 0, symbol].iter().filter(|x| **x).count();
    // смены «класса» символов подряд: у слов и camelCase их мало, у паролей — много
    let class_of = |c: char| if c.is_ascii_lowercase() { 0 } else if c.is_ascii_uppercase() { 1 } else if c.is_ascii_digit() { 2 } else { 3 };
    let switches = t.chars().zip(t.chars().skip(1)).filter(|(a, b)| class_of(*a) != class_of(*b)).count();

    let strong = classes >= 3 && symbol && digit > 0;
    let random = classes >= 3 && n >= 12 && digit >= 2 && switches * 2 >= n;
    // буквы обоих регистров и много цифр (≥ 40%) — в словах и именах переменных так не бывает
    let digity = lower && upper && n >= 10 && digit * 5 >= n * 2;
    (strong || random || digity).then_some("пароль")
}

#[cfg(test)]
mod tests {
    use super::detect;
    #[test]
    fn secrets() {
        assert_eq!(detect("Tr0ub4dor&3"), Some("пароль"));
        assert_eq!(detect("hK8$zq!Lw2pA"), Some("пароль"));
        assert_eq!(detect("x7Gq2Lp9Rt4Vm8Kd"), Some("пароль"));
        assert_eq!(detect("ghp_abcdefghijklmnopqrstuvwxyz0123456789"), Some("токен GitHub"));
        assert_eq!(detect("sk-ant-api03-abcdefghijklmnopqrstuvwxyz"), Some("ключ Anthropic"));
        assert_eq!(detect("AKIAIOSFODNN7EXAMPLE"), Some("ключ AWS"));
        assert_eq!(detect("4242 4242 4242 4242"), Some("номер карты"));
        assert_eq!(detect("2200123412341234"), Some("номер карты"));
        assert_eq!(detect("a8K29d73Mx0451p9QZ28"), Some("пароль"));
        assert!(super::from_vault("Passwords") && super::from_vault("Пароли"));
        assert_eq!(detect("-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----"), Some("приватный ключ"));
    }
    #[test]
    fn not_secrets() {
        for s in [
            "hello world", "https://svs.gsfc.nasa.gov/14146", "user@example.com", "/Users/me/file.txt",
            "setTimeout", "useEffect2", "my_file-v2.tar.gz", "550e8400-e29b-41d4-a716-446655440000",
            "Привет из Quasar ✦", "1234567890123", "README.md", "iPhone15Pro", "iPhone15ProMax2023", "1234567890123456", "48666814", "fn main() {}", "2026-11-28",
        ] {
            assert_eq!(detect(s), None, "{s}");
        }
    }
}
