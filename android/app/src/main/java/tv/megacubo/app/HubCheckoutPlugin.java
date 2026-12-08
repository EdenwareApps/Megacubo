package tv.megacubo.app;

import app.edenware.checkout.HubCheckout;
import com.getcapacitor.JSObject;
import com.getcapacitor.JSArray;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "HubCheckout")
public class HubCheckoutPlugin extends Plugin {
    @PluginMethod
    public void getPreferredSystemLanguages(PluginCall call) {
        JSArray languages = new JSArray();
        String tags = getActivity().getResources().getConfiguration().getLocales().toLanguageTags();
        for (String tag : tags.split(",")) {
            if (!tag.isEmpty()) languages.put(tag);
        }
        call.resolve(new JSObject().put("languages", languages));
    }

    @PluginMethod
    public void open(PluginCall call) {
        String url = call.getString("url");
        String country = call.getString("country");
        new Thread(() -> {
            boolean opened = HubCheckout.open(getContext(), url, country);
            call.resolve(new JSObject().put("opened", opened));
        }, "hub-checkout").start();
    }
}
