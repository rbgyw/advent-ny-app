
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
  xmlns:v="urn:schemas-microsoft-com:vml"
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

    body, table, td, p {
      margin: 0;
      padding: 0;
    }

    table {
      border-collapse: collapse;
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

    .outer {
      width: 100%;
      max-width: 600px;
    }

    .content-pad {
      padding: 38px 38px 20px;
    }

    .paper-pad {
      padding: 35px 28px 42px;
    }

    .envelope-front {
      height: 110px;
    }

    @media screen and (max-width: 600px) {
      .content-pad {
        padding: 24px 16px 16px !important;
      }

      .paper-pad {
        padding: 28px 16px 32px !important;
      }

      .heading {
        font-size: 32px !important;
        line-height: 1.15 !important;
      }

      .message {
        font-size: 17px !important;
        line-height: 1.6 !important;
      }

      .signature-name {
        font-size: 20px !important;
      }

      .envelope-front {
        height: 85px !important;
      }

      .envelope-side {
        width: 8px !important;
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
    font-size:1px;
    line-height:1px;
    color:#fff4e1;
    max-height:0;
    max-width:0;
    opacity:0;
    overflow:hidden;
    mso-hide:all;
  ">
    Коллега отправил вам новогоднюю благодарность.
  </div>

  <!-- ВНЕШНИЙ КОНТЕЙНЕР -->

  <table role="presentation"
    width="100%"
    cellpadding="0"
    cellspacing="0"
    border="0"
    bgcolor="#fff4e1">

    <tr>
      <td align="center" valign="top">

        <!--[if mso]>
        <table role="presentation"
          width="600"
          align="center"
          cellpadding="0"
          cellspacing="0"
          border="0">
          <tr><td>
        <![endif]-->

        <table role="presentation"
          class="outer"
          width="100%"
          cellpadding="0"
          cellspacing="0"
          border="0"
          style="
            width:100%;
            max-width:600px;
            background-color:#fff4e1;
          ">

          <!-- ====================== -->
          <!-- ШАПКА: ЕДИНСТВЕННАЯ КАРТИНКА -->
          <!-- ====================== -->

          <tr>
            <td
              align="center"
              bgcolor="#bf4215"
              style="padding:0;"
            >
              <img
                src="${HEADER_URL}"
                width="600"
                alt="Новогодний адвент-календарь ГЕРОФАРМ"
                style="
                  display:block;
                  width:100%;
                  max-width:600px;
                  height:auto;
                  border:0;
                  color:#fff4e1;
                  font-family:Arial,sans-serif;
                  font-size:20px;
                "
              >
            </td>
          </tr>

          <!-- ====================== -->
          <!-- ОСНОВНАЯ ЧАСТЬ -->
          <!-- ====================== -->

          <tr>
            <td
              class="content-pad"
              style="padding:38px 38px 20px;"
            >

              <table role="presentation"
                width="100%"
                cellpadding="0"
                cellspacing="0"
                border="0">

                <tr>

                  <!-- ЛЕВЫЙ КРАЙ КОНВЕРТА -->

                  <td
                    class="envelope-side"
                    width="12"
                    valign="bottom"
                    bgcolor="#791b08"
                    style="
                      width:12px;
                      font-size:0;
                      line-height:0;
                      background-color:#791b08;
                      background-image:linear-gradient(
                        to bottom,
                        #fff4e1 0px,
                        #fff4e1 75px,
                        #791b08 75px,
                        #791b08 100%
                      );
                    "
                  >
                    &nbsp;
                  </td>

                  <!-- ЛИСТОК ПИСЬМА -->

                  <td valign="top">

                    <table role="presentation"
                      width="100%"
                      cellpadding="0"
                      cellspacing="0"
                      border="0"
                      bgcolor="#fffbf5"
                      style="
                        background-color:#fffbf5;
                        border:1px solid #c99b69;
                      ">

                      <tr>
                        <td style="padding:8px;">

                          <!-- ВТОРАЯ РАМКА -->

                          <table role="presentation"
                            width="100%"
                            cellpadding="0"
                            cellspacing="0"
                            border="0"
                            style="
                              border:1px solid #c99b69;
                              background-color:#fffbf5;
                            ">

                            <tr>
                              <td
                                class="paper-pad"
                                style="padding:35px 28px 42px;"
                              >

                                <!-- НАДЗАГОЛОВОК -->

                                <p style="
                                  font-family:Arial,Helvetica,sans-serif;
                                  font-size:12px;
                                  line-height:18px;
                                  font-weight:bold;
                                  letter-spacing:0.6px;
                                  color:#ad2c11;
                                  margin:0;
                                ">
                                  ДЛЯ ВАС — ОТ КОЛЛЕГИ
                                </p>

                                <table role="presentation"
                                  width="100%"
                                  cellpadding="0"
                                  cellspacing="0">
                                  <tr>
                                    <td height="14"
                                      style="font-size:0;line-height:14px;">
                                      &nbsp;
                                    </td>
                                  </tr>
                                </table>

                                <!-- ЗАГОЛОВОК -->

                                <p class="heading" style="
                                  font-family:Georgia,'Times New Roman',serif;
                                  font-size:39px;
                                  line-height:1.15;
                                  font-weight:normal;
                                  color:#603e2d;
                                  margin:0;
                                ">
                                  Вам сказали спасибо!
                                </p>

                                <table role="presentation"
                                  width="100%"
                                  cellpadding="0"
                                  cellspacing="0">
                                  <tr>
                                    <td height="24"
                                      style="font-size:0;line-height:24px;">
                                      &nbsp;
                                    </td>
                                  </tr>
                                </table>

                                <!-- ЗОЛОТИСТАЯ ЛИНИЯ -->

                                <table role="presentation"
                                  width="100%"
                                  cellpadding="0"
                                  cellspacing="0">
                                  <tr>
                                    <td
                                      height="1"
                                      bgcolor="#d3ab7d"
                                      style="
                                        height:1px;
                                        font-size:0;
                                        line-height:1px;
                                      "
                                    >
                                      &nbsp;
                                    </td>
                                  </tr>
                                </table>

                                <table role="presentation"
                                  width="100%"
                                  cellpadding="0"
                                  cellspacing="0">
                                  <tr>
                                    <td height="25"
                                      style="font-size:0;line-height:25px;">
                                      &nbsp;
                                    </td>
                                  </tr>
                                </table>

                                <!-- ТЕКСТ БЛАГОДАРНОСТИ -->

                                <div
                                  class="message"
                                  style="
                                    font-family:Arial,Helvetica,sans-serif;
                                    font-size:19px;
                                    line-height:1.6;
                                    color:#704b32;
                                    overflow-wrap:break-word;
                                    word-wrap:break-word;
                                  "
                                >${gratitudeHtml}</div>

                                <table role="presentation"
                                  width="100%"
                                  cellpadding="0"
                                  cellspacing="0">
                                  <tr>
                                    <td height="32"
                                      style="font-size:0;line-height:32px;">
                                      &nbsp;
                                    </td>
                                  </tr>
                                </table>

                                <!-- ПОДПИСЬ -->

                                <p style="
                                  font-family:Arial,Helvetica,sans-serif;
                                  font-size:15px;
                                  line-height:1.5;
                                  color:#896044;
                                  margin:0 0 6px;
                                ">
                                  С наилучшими пожеланиями,
                                </p>

                                <p
                                  class="signature-name"
                                  style="
                                    font-family:Georgia,'Times New Roman',serif;
                                    font-size:23px;
                                    line-height:1.35;
                                    color:#ad2c11;
                                    margin:0;
                                    overflow-wrap:break-word;
                                    word-wrap:break-word;
                                  "
                                >${senderNameHtml}</p>

                              </td>
                            </tr>
                          </table>

                        </td>
                      </tr>
                    </table>

                  </td>

                  <!-- ПРАВЫЙ КРАЙ КОНВЕРТА -->

                  <td
                    class="envelope-side"
                    width="12"
                    valign="bottom"
                    bgcolor="#791b08"
                    style="
                      width:12px;
                      font-size:0;
                      line-height:0;
                      background-color:#791b08;
                      background-image:linear-gradient(
                        to bottom,
                        #fff4e1 0px,
                        #fff4e1 75px,
                        #791b08 75px,
                        #791b08 100%
                      );
                    "
                  >
                    &nbsp;
                  </td>

                </tr>

                <!-- ====================== -->
                <!-- ПЕРЕДНЯЯ ЧАСТЬ КОНВЕРТА -->
                <!-- ====================== -->

                <tr>
                  <td
                    colspan="3"
                    bgcolor="#ad3015"
                    style="
                      padding:0;
                      font-size:0;
                      line-height:0;
                      background-color:#ad3015;
                    "
                  >

                    <!-- СОВРЕМЕННЫЕ ПОЧТОВЫЕ КЛИЕНТЫ -->

                    <!--[if !mso]><!-->

                    <table role="presentation"
                      width="100%"
                      cellpadding="0"
                      cellspacing="0"
                      border="0"
                      bgcolor="#ad3015">

                      <tr>
                        <td
                          class="envelope-front"
                          height="110"
                          style="
                            height:110px;
                            font-size:0;
                            line-height:0;
                            background-color:#ad3015;

                            background-image:
                              linear-gradient(
                                to bottom left,
                                transparent 49.5%,
                                #df9259 49.8%,
                                #92240c 50.2%,
                                transparent 50.5%
                              ),
                              linear-gradient(
                                to bottom right,
                                transparent 49.5%,
                                #df9259 49.8%,
                                #92240c 50.2%,
                                transparent 50.5%
                              ),
                              linear-gradient(
                                to bottom right,
                                #ad3015 49.5%,
                                #d67a39 50%,
                                #c4421b 50.5%
                              ),
                              linear-gradient(
                                to bottom left,
                                #ad3015 49.5%,
                                #d67a39 50%,
                                #c4421b 50.5%
                              );

                            background-size:
                              50% 100%,
                              50% 100%,
                              50% 100%,
                              50% 100%;

                            background-position:
                              left top,
                              right top,
                              left top,
                              right top;

                            background-repeat:no-repeat;

                            border-top:1px solid #d68b48;
                            border-bottom:2px solid #791b08;
                          "
                        >
                          &nbsp;
                        </td>
                      </tr>
                    </table>

                    <!--<![endif]-->

                    <!-- КЛАССИЧЕСКИЙ OUTLOOK: VML -->

                    <!--[if mso]>

                    <v:group
                      coordorigin="0,0"
                      coordsize="524,110"
                      style="
                        position:relative;
                        width:524px;
                        height:110px;
                      "
                    >

                      <v:rect
                        fillcolor="#ad3015"
                        stroked="false"
                        style="
                          position:absolute;
                          left:0;
                          top:0;
                          width:524;
                          height:110;
                        "
                      />

                      <v:shape
                        coordsize="524,110"
                        path="m 0,110 l 262,18,524,110 x e"
                        fillcolor="#c4421b"
                        strokecolor="#d67a39"
                        strokeweight="1px"
                        style="
                          position:absolute;
                          left:0;
                          top:0;
                          width:524;
                          height:110;
                        "
                      />

                      <v:shape
                        coordsize="524,110"
                        path="m 0,0 l 262,84,524,0 x e"
                        fillcolor="#ad3015"
                        strokecolor="#d68b48"
                        strokeweight="1px"
                        style="
                          position:absolute;
                          left:0;
                          top:0;
                          width:524;
                          height:110;
                        "
                      />

                    </v:group>

                    <![endif]-->

                  </td>
                </tr>

              </table>

            </td>
          </tr>

          <!-- ====================== -->
          <!-- ПОДВАЛ ПИСЬМА -->
          <!-- ====================== -->

          <tr>
            <td
              align="center"
              style="padding:4px 20px 30px;"
            >

              <p style="
                font-family:Arial,Helvetica,sans-serif;
                font-size:10px;
                line-height:16px;
                letter-spacing:1.6px;
                color:#896044;
                text-align:center;
                margin:0;
              ">
                ПРАЗДНИЧНАЯ ПОЧТА ГЕРОФАРМ
              </p>

            </td>
          </tr>

        </table>

        <!--[if mso]>
          </td></tr>
        </table>
        <![endif]-->

      </td>
    </tr>
  </table>

</body>
</html>`,
  };
}
