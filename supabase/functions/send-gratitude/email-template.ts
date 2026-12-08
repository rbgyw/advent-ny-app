
const HEADER_URL =
  'https://geropharm-advent.ru/email/gratitude/header.png';

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char]!);
}

export function renderGratitudeEmail(letter: {
  message: string;
  anonymous: boolean;
  senderName: string;
}) {
  const signature = letter.anonymous
    ? 'Твой тайный Дед Мороз'
    : letter.senderName;

  const gratitudeHtml = escapeHtml(letter.message)
    .replace(/\r\n|\r|\n/g, '<br>');

  const senderNameHtml = escapeHtml(signature);

  const text = `${letter.message}\n\nС наилучшими пожеланиями,\n${signature}\n\nПраздничная почта ГЕРОФАРМ`;

  return {
    subject: 'Вам письмо благодарности · ГЕРОФАРМ',

    text,

    html: `<!doctype html>
<html lang="ru"
  xmlns:o="urn:schemas-microsoft-com:office:office">

<head>
  <meta charset="utf-8">

  <meta name="viewport"
    content="width=device-width,initial-scale=1">

  <meta name="color-scheme" content="light">
  <meta name="supported-color-schemes" content="light">

  <title>Вам сказали спасибо!</title>

  <!--[if mso]>
  <xml>
    <o:OfficeDocumentSettings>
      <o:PixelsPerInch>96</o:PixelsPerInch>
    </o:OfficeDocumentSettings>
  </xml>
  <![endif]-->

  <style>
    :root {
      color-scheme: light;
      supported-color-schemes: light;
    }

    body {
      margin: 0;
      padding: 0;
      -webkit-text-size-adjust: 100%;
      -ms-text-size-adjust: 100%;
    }

    table {
      mso-table-lspace: 0pt;
      mso-table-rspace: 0pt;
    }

    img {
      display: block;
      border: 0;
      outline: none;
      text-decoration: none;
      -ms-interpolation-mode: bicubic;
    }

    .email-container {
      width: 100%;
      max-width: 600px;
    }

    @media screen and (max-width: 600px) {
      .content-padding {
        padding: 28px 20px 34px !important;
      }

      .heading {
        font-size: 32px !important;
        line-height: 38px !important;
      }

      .message-padding {
        padding: 24px 18px !important;
      }

      .message {
        font-size: 16px !important;
        line-height: 25px !important;
      }

      .header-image {
        width: 100% !important;
        height: auto !important;
      }
    }

    @media screen and (max-width: 380px) {
      .content-padding {
        padding-left: 16px !important;
        padding-right: 16px !important;
      }

      .heading {
        font-size: 28px !important;
        line-height: 34px !important;
      }
    }
  </style>
</head>

<body style="
  margin:0;
  padding:0;
  background-color:#fff4e1;
">

  <!-- ПРЕХЕДЕР -->

  <div style="
    display:none;
    max-height:0;
    max-width:0;
    overflow:hidden;
    opacity:0;
    font-size:1px;
    line-height:1px;
    color:#fff4e1;
    mso-hide:all;
  ">
    Коллега отправил вам новогоднюю благодарность.
  </div>

  <!-- ВНЕШНИЙ КОНТЕЙНЕР -->

  <table
    role="presentation"
    width="100%"
    cellpadding="0"
    cellspacing="0"
    border="0"
    bgcolor="#fff4e1"
    style="
      width:100%;
      background-color:#fff4e1;
      border-collapse:collapse;
    "
  >
    <tr>
      <td align="center" valign="top">

        <!-- ФИКСИРОВАННАЯ ШИРИНА ДЛЯ OUTLOOK -->

        <!--[if mso]>
        <table
          role="presentation"
          width="600"
          cellpadding="0"
          cellspacing="0"
          border="0"
          align="center"
        >
          <tr>
            <td>
        <![endif]-->

        <!-- ОСНОВНОЕ ПИСЬМО -->

        <table
          role="presentation"
          class="email-container"
          width="100%"
          cellpadding="0"
          cellspacing="0"
          border="0"
          bgcolor="#fff4e1"
          style="
            width:100%;
            max-width:600px;
            background-color:#fff4e1;
            border-radius:24px;
            border-collapse:separate;
            border-spacing:0;
            overflow:hidden;
          "
        >

          <!-- ====================== -->
          <!-- ШАПКА ПИСЬМА -->
          <!-- ====================== -->

          <tr>
            <td
              align="center"
              bgcolor="#bd4215"
              style="
                padding:0;
                font-size:0;
                line-height:0;
                background-color:#bd4215;
                border-radius:24px 24px 0 0;
                overflow:hidden;
              "
            >

              <img
                class="header-image"
                src="${HEADER_URL}"
                width="600"
                alt="ГЕРОФАРМ — Новогодний адвент-календарь"
                style="
                  display:block;
                  width:100%;
                  max-width:600px;
                  height:auto;
                  border:0;
                  border-radius:24px 24px 0 0;
                  color:#fff4e1;
                  font-family:Arial,sans-serif;
                  font-size:18px;
                  line-height:24px;
                "
              >

            </td>
          </tr>

          <!-- ====================== -->
          <!-- ОСНОВНАЯ ЧАСТЬ -->
          <!-- ====================== -->

          <tr>
            <td
              class="content-padding"
              bgcolor="#fff4e1"
              style="
                padding:32px 40px 42px;
                background-color:#fff4e1;
                border-radius:0 0 24px 24px;
              "
            >

              <table
                role="presentation"
                width="100%"
                cellpadding="0"
                cellspacing="0"
                border="0"
                style="
                  width:100%;
                  border-collapse:collapse;
                "
              >

                <!-- НАДЗАГОЛОВОК -->

                <tr>
                  <td style="
                    font-family:Inter,Arial,Helvetica,sans-serif;
                    font-size:12px;
                    line-height:16px;
                    font-weight:700;
                    color:#a7280b;
                    text-align:left;
                  ">
                    8 ДЕКАБРЯ · ДЕНЬ БЛАГОДАРНОСТЕЙ
                  </td>
                </tr>

                <tr>
                  <td
                    height="8"
                    style="
                      height:8px;
                      font-size:0;
                      line-height:8px;
                    "
                  >&nbsp;</td>
                </tr>

                <!-- ЗАГОЛОВОК -->

                <tr>
                  <td
                    class="heading"
                    style="
                      font-family:'STIX Two Text',Georgia,
                        'Times New Roman',serif;
                      font-size:38px;
                      line-height:46px;
                      font-weight:400;
                      color:#623c28;
                      text-align:left;
                    "
                  >
                    Вам сказали спасибо!
                  </td>
                </tr>

                <!-- ОТСТУП ПЕРЕД КАРТОЧКОЙ -->

                <tr>
                  <td
                    height="14"
                    style="
                      height:14px;
                      font-size:0;
                      line-height:14px;
                    "
                  >&nbsp;</td>
                </tr>

                <!-- ====================== -->
                <!-- КАРТОЧКА БЛАГОДАРНОСТИ -->
                <!-- ====================== -->

                <tr>
                  <td>

                    <table
                      role="presentation"
                      width="100%"
                      cellpadding="0"
                      cellspacing="0"
                      border="0"
                      bgcolor="#fcf8ed"
                      style="
                        width:100%;
                        table-layout:fixed;
                        background-color:#fcf8ed;
                        border:1px solid #dfc49e;
                        border-radius:16px;
                        border-collapse:separate;
                        border-spacing:0;
                      "
                    >

                      <tr>
                        <td
                          class="message-padding"
                          style="
                            padding:34px 24px 22px;
                            background-color:#fcf8ed;
                            border-radius:16px;
                          "
                        >

                          <!-- ДИНАМИЧЕСКИЙ ТЕКСТ -->

                          <div
                            class="message"
                            style="
                              margin:0;
                              padding:0;
                              font-family:Inter,Arial,
                                Helvetica,sans-serif;
                              font-size:17px;
                              line-height:26px;
                              font-weight:400;
                              color:#70492c;
                              text-align:left;
                              overflow-wrap:break-word;
                              word-wrap:break-word;
                              word-break:break-word;
                            "
                          >${gratitudeHtml}</div>

                        </td>
                      </tr>

                    </table>

                  </td>
                </tr>

                <!-- ОТСТУП ПЕРЕД ПОДПИСЬЮ -->

                <tr>
                  <td
                    height="18"
                    style="
                      height:18px;
                      font-size:0;
                      line-height:18px;
                    "
                  >&nbsp;</td>
                </tr>

                <!-- ====================== -->
                <!-- ПОДПИСЬ -->
                <!-- ====================== -->

                <tr>
                  <td style="
                    font-family:Inter,Arial,Helvetica,sans-serif;
                    font-size:15px;
                    line-height:22px;
                    font-weight:400;
                    color:#836045;
                    text-align:left;
                  ">
                    С наилучшими пожеланиями,
                  </td>
                </tr>

                <tr>
                  <td
                    height="3"
                    style="
                      height:3px;
                      font-size:0;
                      line-height:3px;
                    "
                  >&nbsp;</td>
                </tr>

                <!-- ДИНАМИЧЕСКОЕ ИМЯ -->

                <tr>
                  <td style="
                    font-family:Inter,Arial,Helvetica,sans-serif;
                    font-size:17px;
                    line-height:22px;
                    font-weight:700;
                    color:#623c28;
                    text-align:left;
                    overflow-wrap:break-word;
                    word-wrap:break-word;
                  ">${senderNameHtml}</td>
                </tr>

              </table>

            </td>
          </tr>

        </table>

        <!--[if mso]>
            </td>
          </tr>
        </table>
        <![endif]-->

      </td>
    </tr>
  </table>

</body>
</html>`,
  };
}
