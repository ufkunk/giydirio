# KVKK aydınlatma metni

<!-- TASLAK -->

Bu metin, 6698 sayılı Kişisel Verilerin Korunması Kanunu'nun (KVKK) 10. maddesi uyarınca, Giydirio uygulamasını ve web sayfalarını kullanırken kişisel verilerinin nasıl işlendiğini anlatır. Her verinin ayrıntısı ve saklama süresi Gizlilik politikasındadır; iki metin aynı bilgiye dayanır.

## Veri sorumlusu

{{DATA_CONTROLLER_NAME}}, {{DATA_CONTROLLER_ADDRESS}}. İletişim: {{SUPPORT_EMAIL}}.

## İşlenen kişisel veriler

- **Hesap:** e-posta adresi, kullanıcı adı, görünen ad, şifrenin geri çevrilemeyen özeti, "yaş kontrolü geçti" bilgisi ve tarihi. Doğum tarihi yalnız kayıtta yaş kontrolü için kullanılır, saklanmaz.
- **Oturum kayıtları:** oturum anahtarının geri çevrilemeyen özeti, oluşturulma, son kullanım ve bitiş zamanı.
- **Kullanıcı içeriği:** kıyafet fotoğrafları (orijinal ve arka planı temizlenmiş kesik görüntü), fotoğraf dosyasının geri çevrilemeyen özeti (aynı fotoğrafı bulmak için), fotoğraftan otomatik önerilen renk, etiketleri, görünüm seçimi ve temizleme durumu, Kirli/Temiz durumu, paylaşım fotoğrafları, açıklamaları, parça kopyaları ve paylaşımla birlikte saklanan aktivite ile o günün havası (en yüksek sıcaklık ve yağış bilgisi ya da elle seçilen mevsim). Fotoğraflardaki konum bilgisi (EXIF/GPS) silinir.
- **Uygulama içi etkileşimler:** Giydiklerim kayıtları (tarih, giyilen parçalar, seçilen aktivite ve o günün havası: en yüksek sıcaklık ve yağış bilgisi ya da elle seçilen mevsim), Beğendiğim kombinler, öneri geri bildirimleri, beğeniler, arkadaşlıklar ve arkadaşlık istekleri, engellemeler, şikayet ettiğin için gizlenen paylaşımlar, aynı gün gösterilen kombinler. Bir Giydiklerim kaydının hangi güne ait olduğu telefonunun saat dilimine göre hesaplanır; saat dilimi saklanmaz, yalnız tarih saklanır.
- **Tercihler:** kayıtlı şehir, son seçilen aktivite, seçilen avatar. Avatar seçimi yalnız görünüm içindir; cinsiyet veya inanç beyanı olarak istenmez, öyle kullanılmaz ve kimseyle paylaşılmaz.
- **Sözleşme ve rıza kayıtları:** kabul edilen metin sürümü ve tarih-saati, konum rızasının verildiği veya geri çekildiği tarih-saat ve metin sürümü.
- **Bildirimler**, **şikayetler** (neden, açıklama, tarih, şikayet eden ve edilen bağlantısı; kullanıcı şikayetinde ayrıca şikayet edilenin son 30 günde şikayet edene gönderdiği arkadaşlık isteği sayısı ve o an şikayet edene görünen paylaşımlarının bağlantısı) ve **moderasyon kayıtları** (moderatör işlemleri ve görüntülemeleri).
- **Güvenlik kayıtları:** giriş kilidi ve istek sınırı sayaçları, doğrulama ve şifre sıfırlama kodlarının özeti, IP adresinin geri çevrilemeyen özeti (IP adresinin kendisi saklanmaz), kayıt sınırı için kurulum kimliğinin özeti (hesaba bağlı değil), askıdayken silinen hesabın e-posta özeti (engel listesi).
- **Yükleyen kurulumun özeti:** fotoğrafı yükleyen telefonun kurulum kimliğinin geri çevrilemeyen özeti; hesaba bağlıdır ve kısa süre içinde aynı telefondan yüklenen parçaları birbirine bağlayabilir.
- **Kayıt sırasındaki geçici veriler:** 24 saat ayrılan kullanıcı adı ve kayıt isteği kimliğinin özeti; e-postası doğrulanmamış hesap.
- **Konum:** yalnız açık rızanla, yaklaşık 2 km'ye (en az 3 km²'lik alana) yuvarlanmış konum. Yalnız istek sırasında kullanılır; saklanmaz ve kimliğinle eşleştirilmez. Bu, hesabında saklanan **kayıtlı şehirden** ayrıdır: kayıtlı şehir, konum yerine kendi seçtiğin şehirdir ve tercihlerinle birlikte saklanır.
- **Uygulama hata kayıtları:** hata mesajı, hatanın kodda yeri, uygulama ve işletim sistemi sürümü, ekran adı. Kimliksizdir; kullanıcı kimliği, e-posta, IP, konum ve kurulum kimliği içermez.
- **Arkadaş araması:** yazdığın arama metni yalnız sonuçları bulmak için işlenir; saklanmaz, kayıtlara yazılmaz.
- **E-posta gönderim işleri:** gönderilecek e-postanın alıcı adresi ve varsa kodu; uyarı e-postalarında adres yerine alıcının hesap kimliği.

## İşleme amaçları

- Hesabını açmak, giriş yapmanı sağlamak ve 16 yaş sınırını uygulamak.
- Gardırobunu tutmak, havaya göre kombin önermek ve seçtiğin kombinleri arkadaşlarınla paylaşmanı sağlamak.
- Sana hesabınla ilgili e-postaları göndermek: kayıt doğrulama kodu, şifre sıfırlama kodu, "zaten hesabın var", "bu adresle hesap açılamıyor", "kodun çok kez yanlış girildi" bilgileri ve "hesabına çok sayıda hatalı giriş denemesi" uyarısı. Moderatörlere "Bekleyen şikayet var" uyarısı (24 saatlik süresi dolmak üzere kayıt varsa bu da belirtilir) ve uygulama sahibine sunucu işletim uyarıları da e-postayla gider. Pazarlama e-postası gönderilmez.
- Hesapları ve hizmeti korumak, kötüye kullanımı ve kaba kuvvet denemelerini önlemek.
- Topluluk kurallarını uygulamak, şikayetleri incelemek, uygunsuz içeriği kaldırmak ve itirazları değerlendirmek.
- Uygulamadaki hataları bulup düzeltmek. Kullanım analitiği yapılmaz.
- Rıza verdiysen konumuna göre günün havasını göstermek.

Verilerin takip veya reklam için kullanılmaz, satılmaz. Uygulamada reklam, analitik veya üçüncü taraf çökme raporlama aracı yoktur.

## Toplama yöntemi ve hukuki sebepler

Verilerin, uygulamaya ve web sayfalarına girdiğin bilgilerden ve uygulamayı kullanırken otomatik yollarla, elektronik ortamda toplanır. KVKK'nın 5. maddesindeki şu hukuki sebeplere dayanılır:

- **Sözleşmenin kurulması veya ifasıyla doğrudan ilgili olması:** hesap, oturum kayıtları, kullanıcı içeriği, etkileşimler, tercihler (kayıtlı şehir ve avatar dahil), bildirimler, hesap e-postaları, arkadaş araması ve kimliksiz hava önbelleği (en çok 30 dakika).
- **Meşru menfaat (hizmetin güvenliği ve düzgün çalışması):** güvenlik kayıtları, kayıt sırasındaki geçici veriler, silinen hesabın kilitli kullanıcı adı, engel listesi, yükleyen kurulumun özeti, kimliksiz hata kayıtları, yedekler, hatalı giriş uyarıları, moderatörlerin e-posta adresinin şikayet uyarıları için kullanılması ve uygulama sahibine gönderilen sunucu işletim uyarıları.
- **Bir hakkın tesisi, kullanılması veya korunması ve hukuki yükümlülüğün yerine getirilmesi:** sözleşme ve rıza kayıtları, şikayetler ve moderasyon kayıtları.
- **Açık rıza:** konum. Rızanı Ayarlar > Hava ve konum ekranından istediğin zaman geri çekebilirsin; o zaman şehir seçerek devam edebilirsin.

## Verilerin kimlere aktarıldığı

- **Hetzner Online GmbH:** sunucu hizmeti. Bütün verilerin Finlandiya'daki (Helsinki) veri merkezindeki sunucularımızda saklanır.
- **Brevo:** e-posta gönderim servisi (Avrupa Birliği). Yukarıdaki e-postalar için alıcının e-posta adresi ve e-posta içeriği (kod e-postalarında kod) iletilir; Brevo e-postaları bizim adımıza gönderir.
- **MET Norway:** hava servisi (Norveç). Yalnız yaklaşık 2 km'ye yuvarlanmış konum veya kayıtlı şehrin merkez koordinatı gönderilir; adın, e-postan, hesap kimliğin ve IP adresin gönderilmez.
- **Google Play Hizmetleri konum bileşeni (yalnız Android):** Android'de konum, Google'ın şartlarıyla dağıtılan ve telefonundaki Google Play Hizmetleri ile çalışan bu kütüphaneyle okunur; Google tarafındaki işleme Google'ın kendi kurallarına tabidir. iPhone'da bu bileşen yoktur.
- **Moderatörler:** Uygulama sahibi ve onun seçtiği en çok 2 moderatör, yalnız bir şikayet kaydı açıkken o kaydın kapsamındaki içeriği görebilir; şikayetin nedeni, açıklaması ve tarihi de buna dahildir. Gardırobunu, Giydiklerim'i ve şikayet kapsamı dışındaki paylaşımlarını göremez; şikayet edenin kimliğini görmez. Her görüntüleme kaydedilir; kayıt sonuçlanınca erişim kalkar. Bundan ayrı olarak, bir hesap askıdaysa moderatörler askı sürdükçe o hesabın kullanıcı adını, görünen adını, askı tarihini ve hesabı askıya alanın kullanıcı adını görür. Moderatörlerin e-posta adresi şikayet uyarıları için kullanılır.
- **Diğer kullanıcılar:** Paylaşımların yalnız arkadaşlarına görünür (şikayet incelemesi dışında, yukarıda). Arkadaşların paylaşımda fotoğraf, açıklama ve parça görselleriyle birlikte seçtiğin aktiviteyi ve o günün havasını da (en yüksek sıcaklık ve yağış bilgisi ya da elle seçtiğin mevsim) görür; hava bilgisiyle birlikte konumun veya kayıtlı şehrin gösterilmez. Kullanıcı adın ve görünen adın, seni aramada bulan kullanıcılara ve arkadaşlarına görünür. Bir paylaşımı beğenirsen bu iki ad, o paylaşımı görebilen herkese de görünür: paylaşan kişiye ve seninle arkadaş olmasalar da onun diğer arkadaşlarına.

## Yurt dışına aktarım

Sunucular Türkiye dışında olduğu için kişisel verilerin KVKK'nın 9. maddesi kapsamında yurt dışına aktarılır:

- Uygulamadaki bütün verilerin (hesap bilgileri, kıyafet ve paylaşım fotoğrafları, uygulama içi etkileşimler) Finlandiya'daki (Helsinki) sunuculara aktarılır.
- E-postalar için e-posta adresin ve e-posta içeriği Avrupa Birliği'ndeki Brevo servisine aktarılır.
- Hava için yaklaşık 2 km'ye yuvarlanmış konum veya kayıtlı şehrin merkez koordinatı Norveç'teki MET Norway servisine gönderilir; saklanmaz ve kimliğinle eşleştirilmez.

Aktarımın hukuki dayanağı: {{TRANSFER_LEGAL_BASIS}}.

## Saklama süreleri

- Hesap, içerik, etkileşimler, tercihler ve sözleşme ve rıza kayıtları: hesap durdukça (içeriği sen silersen hemen).
- Oturum kayıtları: normal hesapta son kullanımdan 90 gün, moderatör ve uygulama sahibinde girişten 14 gün; çıkışta o oturum, şifre değişikliğinde diğer oturumlar, şifre sıfırlama, askı ve hesap silmede bütün oturumlar hemen silinir.
- Bildirimler 90 gün. Sonuçlanan (kabul edilen, reddedilen, geri çekilen veya engellemeyle kapanan) arkadaşlık istekleri 30 gün. Aynı gün gösterilen kombinler 2 gün (günlük temizlik nedeniyle en çok 3 gün).
- Şikayetler: sonuçlandıktan sonra 1 yıl. Moderasyon kayıtları: kayıt tarihinden 2 yıl (askı kaydı askı sürdükçe; 2 yıl askı kalkınca veya hesap silinince başlar).
- Güvenlik kayıtları: en çok 24 saat; ağ bazlı kod beklemesi en çok yaklaşık 48 saat; günlük kod sınırı uyarı sayacı en çok yaklaşık 3 gün; elle durdurulan e-posta adresi en çok 30 gün.
- Engel listesi: 1 yıl.
- Silinen hesabın kullanıcı adı: başkası alıp senmiş gibi davranamasın diye silmeden sonra 2 yıl kilitli kalır (şikayet ve moderasyon kayıtlarının en uzun süresiyle aynı); 2 yıl dolunca silinir ve ad yeniden alınabilir.
- Kayıt sırasındaki geçici veriler ve doğrulanmamış hesap: en çok yaklaşık 25 saat.
- Yükleyen kurulumun özeti: temizleme bitene kadar, en çok yaklaşık 7 gün.
- Uygulama hata kayıtları: 30 gün (en çok 10.000 kayıt).
- E-posta gönderim işleri: e-posta gönderildikten (veya gönderilemedikten) sonra, e-posta adresin ve kod en çok 1 saat; uyarı e-postalarında yalnız hesap kimliğin en çok yaklaşık 24 saat.
- Konum: saklanmaz; kimliksiz bölge hava önbelleği en çok 30 dakika.
- Konum iznini geri çekersen o andan itibaren konumuna göre hava bilgisi alınmaz. Önceden Giydiklerim'e kaydedilen kombinlerin hava bilgisi (konumun değil), o kayıt veya hesabın silinene kadar saklanır. Silinen veriler yedeklerden 7 gün içinde düşer; yedekleme arızasında bu süre uzayabilir.
- Yedekler: 7 gün. Silinen veriler yedeklerden 7 gün içinde düşer; yedekleme arızasında bu süre uzayabilir.
- Sunucumuzun arka plan işleri durursa bu işlerin yaptığı silmeler gecikir ve bu metindeki süreler uzayabilir (ör. e-postası doğrulanmamış hesap, kayıtta ayrılan veya silinen hesaptan kalan kilitli kullanıcı adı, bildirimler, hata kayıtları, e-posta gönderim kayıtları, silinen hesabın kimliğini taşıyan iş kayıtları ve tek tek ya da hesabınla birlikte sildiğin fotoğrafların dosyaları); işler yeniden başladıktan sonra silme tamamlanır.

## Telefonunda kalan veriler

Bağlantısız açılabilmesi için hesap bilgilerin (e-posta adresin, kullanıcı adın, görünen adın, tercihlerin ve konum rızası durumun), gardırobun, Giydiklerim (aktivite ve o günün havası dahil), Beğendiğim kombinler, kendi paylaşımların, arkadaş listesi, arkadaş profilleri ve paylaşımları, gelen arkadaşlık istekleri, akış ve paylaşım bilgileri (açıklama, aktivite, o günün havası, beğenenler); kendi gardırobunun ve paylaşımlarının görselleri (küçük ve büyük boy); oturum anahtarın (güvenli depoda); kayıttan sonra e-postanı doğrulamanı beklerken e-posta adresin ve doğrulama isteğinin kimliği (güvenli depoda, en çok 24 saat kullanılır; süresi dolan kayıt uygulama açıldığında silinir); bitmemiş (gönderilmeyi bekleyen, gönderilemeyen veya sunucumuzda işlenen) yükleme ve paylaşımların kopyaları (paylaşımda fotoğraf, açıklama, aktivite ve o günün havası); arka plan temizleme modeli ve temizlenen fotoğrafın kopyası; kurulum kimliği telefonunda tutulur. Bağlantısız açılış için tutulan bilgilerin kopyaları sunucudan son alındıktan sonra en çok 7 gün kullanılır; süresi dolan kopya uygulama açıldığında veya uygulama açıkken yapılan bir sonraki kayıtta silinir. Uygulamayı hiç açmazsan telefonunda kalır. Görseller bu süreye girmez; aşağıda yazan durumlarda silinir. Arkadaşlarının paylaşım fotoğrafları diske yazılmaz. Arka plan temizleme telefonunda yapılır, fotoğrafın bunun için hiçbir servise gönderilmez. Uygulamadan çıkış yaptığında ve hesabını uygulamadan sildiğinde bağlantısız kullanım için tutulan kopyalar, görseller, oturum anahtarın, bekleyen doğrulama bilgisi, yükleme kuyruğu ve paylaşım kuyruğu telefonundan silinir; kurulum kimliği silinmez. Oturumun açıkken hesabını uygulamadan silerken bağlantı koparsa ve sonuç öğrenilemezse, uygulama oturumun kapandığını öğrendiği an bunların hepsini, bekleyen yükleme ve paylaşımlar dahil, siler. Telefonda açık oturum yokken askı ekranındaki "Çıkış" bekleyen yükleme ve paylaşımları silmez; oturum yokken hesabını uygulamadan silerken bağlantı koparsa ve sonuç öğrenilemezse bekleyenler yine telefonda kalır. İki durumda da aşağıdaki en çok 7 günlük süre geçerlidir. Oturum yokken uygulamadan yapılan hesap silme tamamlanırsa o telefonda bekleyen bütün yükleme ve paylaşımlar, başka bir hesaba ait olsalar da, hemen silinir.

Oturumun başka bir nedenle kapanırsa (süresi dolarsa, şifreni sıfırlarsan veya başka bir telefondan değiştirirsen, hesabın askıya alınırsa ya da hesabını web'den veya başka bir telefondan silersen) uygulama bunu öğrendiği an oturum anahtarını, bağlantısız kullanım için tutulan kopyaları, görselleri ve henüz yükleme sırasına girmemiş fotoğraf seçimlerinin kopyalarını telefonundan siler. Bunu ancak açıldığında ve internete bağlandığında öğrenebilir; o zamana kadar bu veriler telefonunda kalır. Bitmemiş yüklemelerin ve paylaşımların, fotoğraf kopyalarıyla birlikte, uygulamanın bunu öğrendiği andan itibaren en çok 7 gün bekler; sunucumuzun işlemekte olduğu veya telefonunda arka planı temizlenen fotoğrafların kopyaları da buna dahildir. Yanlarında kime ait olduklarını gösteren hesap kimliğin ve oturumun kapandığı zaman tutulur. Bu sürede aynı hesapla giriş yaparsan kalanları göndermeyi sürdürebilirsin; başka bir hesapla giriş yapılırsa bekleyenler hemen silinir. 24 saatlik paylaşım süresi dolarsa veya telefonunun saati geri alınırsa bekleyenler 7 günden önce de silinebilir. 7 gün dolunca bekleyenler, uygulamayı bir sonraki açışında silinir; uygulamayı hiç açmazsan telefonunda kalır.

iPhone'da uygulamayı kaldırsan da güvenli depodaki kayıtlar (ör. oturum anahtarın, bekleyen doğrulama bilgisi ve kurulum kimliği) telefonunda kalabilir. Uygulamayı yeniden kurarsan bu kayıtlar ilk açılışta kullanılmadan silinir ve yeniden giriş yapman gerekir.

## Hesabını silme

Hesabını uygulamada Ayarlar > "Hesabımı sil" ile veya giriş yapmadan {{DOMAIN}}/hesap/sil adresinden silebilirsin. Silinince verilerin kalıcı olarak silinir. Kullanıcı adın başkası alamasın diye saklanır; silmeden 2 yıl sonra serbest kalır. Yaptığın şikayetler adsız kalır. Hakkındaki şikayet kayıtları kilitli kullanıcı adıyla kalır ve saklama süresi dolunca silinir. Hesabın askıdayken silinirse e-posta özetin 1 yıl engel listesinde kalır. Silmeden kısa süre önce başlamış bir sunucu işinin kaydında hesap kimliğin, iş bittikten sonra en çok yaklaşık 24 saat kalabilir. Sunucumuzun arka plan işleri durursa bu kaydın ve fotoğraf dosyalarının silinmesi gecikebilir (yukarıda "Saklama süreleri"). Silinen veriler yedeklerden 7 gün içinde düşer; yedekleme arızasında bu süre uzayabilir. Ayrıntı Gizlilik politikasındadır.

## Hakların (KVKK md. 11)

- Kişisel verilerinin işlenip işlenmediğini öğrenme.
- İşlenmişse buna ilişkin bilgi isteme.
- İşlenme amacını ve amacına uygun kullanılıp kullanılmadığını öğrenme.
- Yurt içinde veya yurt dışında aktarıldığı üçüncü kişileri bilme.
- Eksik veya yanlış işlenmişse düzeltilmesini isteme.
- KVKK'nın 7. maddesindeki şartlarla silinmesini veya yok edilmesini isteme.
- Düzeltme, silme veya yok etme işlemlerinin verilerin aktarıldığı üçüncü kişilere bildirilmesini isteme.
- Yalnız otomatik sistemlerle analiz edilmesi sonucunda aleyhine bir sonuç çıkmasına itiraz etme.
- Kanuna aykırı işleme nedeniyle zarara uğrarsan zararın giderilmesini isteme.

## Başvuru

Haklarınla ilgili başvurunu, kimliğini doğrulayabilmemiz için hesabında kayıtlı e-posta adresinden {{SUPPORT_EMAIL}} adresine gönderebilir veya yazılı olarak {{DATA_CONTROLLER_ADDRESS}} adresine iletebilirsin. Başvurunu en geç 30 gün içinde sonuçlandırırız; kural olarak ücret alınmaz. Cevabımızı yeterli bulmazsan Kişisel Verileri Koruma Kurulu'na şikayette bulunabilirsin.
