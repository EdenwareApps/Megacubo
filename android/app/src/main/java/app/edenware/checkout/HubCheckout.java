package app.edenware.checkout;

import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

/** Hosted checkout shared by Edenware Android apps distributed outside Google Play. */
public final class HubCheckout {
    private static final String MERCADO_PAGO = "mercadopago";
    private static final String PAYPAL = "paypal";
    private static final String MERCADO_PAGO_PACKAGE = "com.mercadopago.wallet";
    private static final String PAYPAL_PACKAGE = "com.paypal.android.p2pmobile";

    private HubCheckout() {}

    /** Call from a background thread after the user chooses to buy. */
    public static boolean open(Context context, String checkout, String countryCode) {
        Uri hub = Uri.parse(checkout == null ? "" : checkout);
        if (!isHttps(hub) || !"edenware.app".equalsIgnoreCase(hub.getHost()) ||
            hub.getEncodedPath() == null || !hub.getEncodedPath().matches("/hub/pay/[a-zA-Z0-9_-]+/?")) {
            return false;
        }

        String country = countryCode == null ? "" : countryCode.trim().toUpperCase(Locale.ROOT);
        JSONObject options = readJson(requestUri(hub, "options", null, country));
        JSONArray providers = options == null ? null : options.optJSONArray("providers");
        if (providers != null) {
            for (int i = 0; i < providers.length(); i++) {
                String provider = providers.optString(i);
                if (!MERCADO_PAGO.equals(provider) && !PAYPAL.equals(provider)) continue;
                String packageName = MERCADO_PAGO.equals(provider) ? MERCADO_PAGO_PACKAGE : PAYPAL_PACKAGE;
                if (!isInstalled(context, packageName)) continue;

                JSONObject response = readJson(requestUri(hub, "json", provider, country));
                if (response == null || !provider.equals(response.optString("provider"))) continue;
                Uri payment = Uri.parse(response.optString("checkoutUrl"));
                if (isProviderUrl(payment, provider)) {
                    // Mercado Pago's Android app registers its mercadopago:// scheme,
                    // but does not accept the HTTPS checkout URL when addressed by package.
                    Uri appPayment = payment;
                    if (MERCADO_PAGO.equals(provider) && payment.getPath() != null &&
                        payment.getPath().startsWith("/checkout/")) {
                        String appPath = payment.getEncodedPath().substring("/checkout".length());
                        appPayment = payment.buildUpon().scheme("mercadopago")
                            .authority("checkout").encodedPath(appPath).build();
                    }
                    if (launch(context, appPayment, packageName)) return true;
                    return launch(context, payment, null);
                }
            }
        }
        // Let the Hub choose the provider when no usable payment URL was returned.
        return launch(context, requestUri(hub, null, null, country), null);
    }

    private static boolean isInstalled(Context context, String packageName) {
        try {
            return context.getPackageManager().getApplicationInfo(packageName, 0).enabled;
        } catch (PackageManager.NameNotFoundException e) {
            return false;
        }
    }

    private static boolean launch(Context context, Uri target, String packageName) {
        Intent intent = new Intent(Intent.ACTION_VIEW, target)
            .addCategory(Intent.CATEGORY_BROWSABLE)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        if (packageName != null) intent.setPackage(packageName);
        try {
            context.startActivity(intent);
            return true;
        } catch (ActivityNotFoundException | SecurityException e) {
            return false;
        }
    }

    private static Uri requestUri(Uri hub, String format, String provider, String country) {
        Uri.Builder builder = hub.buildUpon().clearQuery().fragment(null);
        for (String key : hub.getQueryParameterNames()) {
            if ("format".equals(key) || "payment".equals(key) || "country".equals(key)) continue;
            for (String value : hub.getQueryParameters(key)) builder.appendQueryParameter(key, value);
        }
        if (format != null) builder.appendQueryParameter("format", format);
        if (provider != null) builder.appendQueryParameter("payment", provider);
        if (country != null && country.matches("[A-Z]{2}")) builder.appendQueryParameter("country", country);
        return builder.build();
    }

    private static boolean isHttps(Uri uri) {
        return "https".equalsIgnoreCase(uri.getScheme()) && uri.getHost() != null &&
            uri.getUserInfo() == null && (uri.getPort() == -1 || uri.getPort() == 443);
    }

    private static boolean isProviderUrl(Uri uri, String provider) {
        if (!isHttps(uri)) return false;
        String host = uri.getHost().toLowerCase(Locale.ROOT);
        return MERCADO_PAGO.equals(provider)
            ? hostMatches(host, "mercadopago.com.br") || hostMatches(host, "mercadopago.com")
            : hostMatches(host, "paypal.com") || hostMatches(host, "paypal.me");
    }

    private static boolean hostMatches(String host, String domain) {
        return host.equals(domain) || host.endsWith("." + domain);
    }

    private static JSONObject readJson(Uri uri) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(uri.toString()).openConnection();
            connection.setConnectTimeout(4000);
            connection.setReadTimeout(5000);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestProperty("Accept", "application/json");
            if (connection.getResponseCode() != 200) return null;
            try (InputStream stream = connection.getInputStream();
                 ByteArrayOutputStream body = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[2048];
                int count;
                while ((count = stream.read(buffer)) != -1) {
                    if (body.size() + count > 32768) return null;
                    body.write(buffer, 0, count);
                }
                return new JSONObject(new String(body.toByteArray(), StandardCharsets.UTF_8));
            }
        } catch (IOException | org.json.JSONException e) {
            return null;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }
}
